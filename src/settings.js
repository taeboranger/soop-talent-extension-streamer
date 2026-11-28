import { applyUnit, unitText } from "./reward-unit.js";
const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

// 폼 입력 id가 곧 규칙 객체의 경로다 ("stay.points" → rules.stay.points).
// 필드를 추가할 때 매핑 코드를 따로 건드리지 않아도 된다.
const FIELD_IDS = [
  "stay.intervalMinutes", "stay.points", "stay.graceSeconds",
  "chat.points", "chat.minLength", "chat.perMinuteCap", "chat.dailyCap",
  "rank.topPoints", "rank.maxRank", "rank.enableWatch", "rank.enableChat",
  "donation.starBalloonRate", "donation.adBalloonRate",
  "subscribe.base", "subscribe.perMonth", "subscribe.maxMonths",
  "fanclub.joinPoints",
  "manual.postPoints", "manual.commentPoints",
];

const getPath = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
function setPath(obj, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((o, k) => (o[k] ??= {}), obj);
  target[last] = value;
}

function setState(kind, text) {
  const el = $("state");
  el.className = `badge ${kind}`;
  el.textContent = text;
}

function setMessage(kind, text) {
  const el = $("message");
  el.className = text ? `notice ${kind}` : "notice";
  el.textContent = unitText(text);
  if (text) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// ---------------------------------------------------------------------------
// 연결 상태
// ---------------------------------------------------------------------------

async function refresh() {
  const s = await send({ type: "STATUS" });
  applyUnit(s?.rewardUnit);
  if (!s?.ok) {
    setState("bad", "오류");
    return;
  }

  const approved = s.loggedIn && s.claimState === "approved";
  $("loggedOutPanel").hidden = s.loggedIn;
  $("accountPanel").hidden = !s.loggedIn;
  // 달란트 기준은 승인된 스트리머만 조회·수정할 수 있다.
  $("rulesSection").hidden = !approved;

  if (!s.loggedIn) {
    setState("warn", "로그인 필요");
    return;
  }

  $("curServer").textContent = s.serverUrl;
  $("curAccount").textContent = s.email || "(이메일 없음)";
  $("curBid").textContent = {
    approved: s.approvedBid,
    pending: "승인 대기 중",
    rejected: "거절됨",
    none: "미신청",
  }[s.claimState] ?? "—";

  if (!approved) {
    setState("warn", s.claimState === "pending" ? "승인 대기" : "연결 필요");
    setMessage("warn", s.claimState === "pending"
      ? "관리자 승인을 기다리는 중입니다. 승인되면 달란트 기준을 설정할 수 있습니다."
      : "확장 아이콘을 눌러 스트리머 연결을 신청해 주세요.");
    return;
  }

  if (s.accountMismatch) {
    setState("bad", "계정 불일치");
    setMessage("bad",
      `현재 SOOP 계정(${s.soopUser.id})이 승인된 스트리머(${s.approvedBid})와 다릅니다. ` +
      `해당 계정으로 로그인해야 랭킹이 수집됩니다.`);
  } else {
    setState("ok", "연결됨");
    setMessage(null);
  }
  loadRules();
}

$("logout").addEventListener("click", async () => {
  if (!confirm("로그아웃하면 랭킹 동기화가 중단됩니다. 계속할까요?")) return;
  await send({ type: "LOGOUT" });
  setMessage("ok", "로그아웃했습니다.");
  refresh();
});

// ---------------------------------------------------------------------------
// 달란트 규칙
// ---------------------------------------------------------------------------

function fillForm(rules) {
  for (const id of FIELD_IDS) {
    const el = $(id);
    if (!el) continue;
    const v = getPath(rules, id);
    if (el.type === "checkbox") el.checked = Boolean(v);
    else el.value = v ?? 0;
  }
  $("rank.maxRank").value=rules.rank?.maxRank??100;
  $("rank.autoDecrease").checked=rules.rank?.decreasePerRank==null;
  $("rank.decreasePerRank").value=rules.rank?.decreasePerRank??1;
  refreshRankPreview();
}

function refreshRankPreview() {
  const top=Number($("rank.topPoints").value), limit=Number($("rank.maxRank").value);
  const auto=$("rank.autoDecrease").checked, step=Number($("rank.decreasePerRank").value);
  $("rank.decreasePerRank").disabled=auto;
  const preview=$("rankPreview");
  if(!Number.isInteger(top)||top<0||!Number.isInteger(limit)||limit<0||limit>100||(!auto&&(!Number.isInteger(step)||step<0))){preview.textContent="유효한 정수를 입력해 주세요";return;}
  if(limit===0||top===0){preview.textContent="랭킹 가산점을 지급하지 않습니다";return;}
  const ranks=[...new Set([1,2,10,50,limit,limit+1,100])].filter(rank=>rank<=100).sort((a,b)=>a-b);
  preview.textContent=unitText(ranks.map(rank=>`${rank}위 ${(rank>limit?0:Math.max(0,auto?Math.ceil(top*(101-rank)/100):top-step*(rank-1))).toLocaleString("ko-KR")} 달란트`).join(" · "));
}
for(const id of ["rank.topPoints","rank.maxRank","rank.autoDecrease","rank.decreasePerRank"]) $(id).addEventListener("input",refreshRankPreview);

function readForm() {
  const rules = {};
  for (const id of FIELD_IDS) {
    const el = $(id);
    if (!el) continue;
    setPath(rules, id, el.type === "checkbox" ? el.checked : Number(el.value));
  }
  rules.rank.decreasePerRank=$("rank.autoDecrease").checked?null:Number($("rank.decreasePerRank").value);
  if(!Number.isInteger(rules.rank.maxRank)||rules.rank.maxRank<0||rules.rank.maxRank>100)throw new Error("지급 순위는 0~100위의 정수로 입력해 주세요.");
  if(rules.rank.decreasePerRank!==null&&(!Number.isInteger(rules.rank.decreasePerRank)||rules.rank.decreasePerRank<0))throw new Error("한 순위당 감소량은 0 이상의 정수로 입력해 주세요.");
  return rules;
}

async function loadRules() {
  const res = await send({ type: "GET_RULES" });
  if (res?.ok) fillForm(res.rules);
  else setMessage("warn", res?.error ?? "달란트 기준을 불러오지 못했습니다.");
}

$("save").addEventListener("click", async () => {
  const btn = $("save");
  btn.disabled = true;
  let rules;
  try { rules=readForm(); } catch(e) { btn.disabled=false; setMessage("bad",e.message);return; }
  const res = await send({ type: "SAVE_RULES", rules });
  btn.disabled = false;

  if (res?.ok) {
    fillForm(res.rules);
    setMessage("ok", "저장했습니다. 지금부터 발생하는 활동에 적용됩니다.");
  } else {
    setMessage("bad", res?.error ?? "저장에 실패했습니다.");
  }
});

$("reset").addEventListener("click", async () => {
  if (!confirm(unitText("모든 달란트 기준을 기본값으로 되돌립니다. 계속할까요?"))) return;
  const res = await send({ type: "RESET_RULES" });
  if (res?.ok) {
    fillForm(res.rules);
    setMessage("ok", "기본값으로 되돌렸습니다.");
  } else {
    setMessage("bad", res?.error ?? "초기화에 실패했습니다.");
  }
});

refresh();
