import { applyUnit, unitText } from "./reward-unit.js";
const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

// local  — 확장이 직접 아는 것 (고정 서비스 주소, SOOP 로그인, 마지막 동기화)
// remote — 서버가 아는 것 (/api/status: DB·세션·채팅 연동·방송)
// 서버에 닿지 못하면 remote만 비고, local로 그릴 수 있는 줄은 그대로 보인다.
let local = null;
let remote = null;

// 채팅 연동 끄기는 두 번 눌러야 적용된다.
// 팝업에서 confirm()을 띄우면 창이 닫혀 버리는 경우가 있어 화면 안에서 확인받는다.
let armedOff = false;

function setState(kind, text) {
  const el = $("state");
  el.className = `badge ${kind}`;
  el.textContent = text;
}

function setMessage(kind, text) {
  const el = $("message");
  el.className = text ? `notice ${kind}` : "notice";
  el.textContent = unitText(text);
}

function relativeTime(ms) {
  if (!ms) return "없음";
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return "방금";
  if (mins < 60) return `${mins}분 전`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

const ago = (iso) => (iso ? relativeTime(new Date(iso).getTime()) : "");

// 왕복이 0.05ms 아래일 때가 흔하다. 그대로 반올림하면 "0ms"가 된다.
const fmtMs = (ms) => (ms > 0 ? `${ms}ms` : "1ms 미만");

function hostOf(url) {
  try { return new URL(url).host; } catch { return url || ""; }
}

// ---------------------------------------------------------------------------
// 연결 상태 표
// ---------------------------------------------------------------------------

function button(text, cls, onClick) {
  const b = document.createElement("button");
  b.className = cls;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

/** 한 줄 추가. 설명이 있으면 바로 아래 작은 글씨로 붙는다. */
function row(name, tone, label, detail, action) {
  const box = $("connRows");

  const v = document.createElement("div");
  v.className = "v";
  const badge = document.createElement("span");
  badge.className = `badge ${tone}`;
  badge.textContent = label;
  v.append(badge);
  if (action) v.append(action);

  const k = document.createElement("span");
  k.className = "k";
  k.textContent = name;

  const r = document.createElement("div");
  r.className = "r";
  r.append(k, v);
  box.append(r);

  if (detail) {
    const d = document.createElement("div");
    d.className = "d";
    d.textContent = unitText(detail);
    box.append(d);
  }
}

function renderConn() {
  const s = local;
  $("connRows").replaceChildren();
  if (!s?.loggedIn) return;

  // 1. 서버
  const host = hostOf(s.serverUrl);
  if (s.serverReachable === false) {
    row("서버", "bad", "연결 안 됨",
      `${host} 에 닿지 못했습니다. 주소와 서버 상태를 확인해 주세요.`);
  } else if (remote?.database) {
    const db = remote.database;
    row("서버", db.tone, db.label,
      db.detail || `${host} · 데이터베이스 ${fmtMs(db.latencyMs)}`);
  } else {
    row("서버", "ok", "연결됨", host);
  }

  // 2. 로그인 세션
  if (s.sessionExpired) {
    row("로그인", "bad", "만료됨", "다시 로그인해 주세요.");
  } else if (remote?.session) {
    const ss = remote.session;
    row("로그인", ss.tone, ss.label,
      ss.detail || [ss.email, ss.daysLeft ? `${ss.daysLeft}일 남음` : ""]
        .filter(Boolean).join(" · "));
  } else {
    row("로그인", "ok", "유지 중", s.email ?? "");
  }

  // 3. SOOP 로그인 — 랭킹을 올릴 수 있는지가 여기서 갈린다
  if (s.soopUser) {
    const mismatch = s.accountMismatch;
    row("SOOP 로그인", mismatch ? "bad" : "ok", mismatch ? "다른 계정" : "확인됨",
      mismatch
        ? `${s.soopUser.id} 로 로그인돼 있습니다. 승인된 스트리머(${s.approvedBid})와 달라 랭킹이 올라가지 않습니다.`
        : `${s.soopUser.nick} (${s.soopUser.id})`);
  } else {
    row("SOOP 로그인", "bad", "로그아웃",
      s.soopError || "SOOP에 스트리머 계정으로 로그인해 주세요.");
  }

  // 4. 연결 승인
  const CLAIM = {
    approved: ["ok", "승인됨"],
    pending: ["warn", "승인 대기"],
    rejected: ["bad", "거절됨"],
    none: ["warn", "미신청"],
  };
  const [ct, cl] = CLAIM[s.claimState] ?? CLAIM.none;
  row("연결 승인", ct, cl,
    s.claimState === "approved" ? s.approvedBid
      : s.claimState === "rejected" ? (s.rejectedNote || "운영자가 신청을 거절했습니다.")
      : s.claimState === "pending" ? "운영자 승인을 기다리는 중입니다."
      : "아래에서 연결을 신청해 주세요.");

  // 5. 채팅 연동 — 승인된 뒤에만 켜고 끌 수 있다
  if (s.claimState === "approved") {
    if (remote?.soopAuth) {
      const a = remote.soopAuth;
      row("공식 API 인증", a.tone, a.label, a.detail || "");
    }
    if (remote?.chat) {
      const c = remote.chat;
      const bits = [c.source, c.detail];
      if (c.broadNo) bits.push(`방송 ${c.broadNo}`);
      if (c.lastPacketAt) bits.push(`마지막 수신 ${ago(c.lastPacketAt)}`);
      row("채팅 연동", c.tone, c.label, bits.filter(Boolean).join(" · "), chatToggle(c));
    } else {
      row("채팅 연동", "warn", "확인 중", "서버에서 상태를 가져오는 중입니다.");
    }

    // 6. 랭킹 동기화 — 확장이 담당하는 유일한 수집이다
    const failed = Boolean(s.lastError);
    const synced = Boolean(s.lastSync?.at);
    row("랭킹 동기화", failed ? "warn" : synced ? "ok" : "warn",
      failed ? "확인 필요" : synced ? "정상" : "아직 없음",
      failed
        ? s.lastError.message
        : `${relativeTime(s.lastSync?.at)} · 하루 한 번 자동으로 올립니다.`);
  }
}

function chatToggle(chat) {
  if (!chat.enabled) {
    return button("켜기", "sm primary", () => setChat(true));
  }
  return button(armedOff ? "정말 끄기" : "끄기", armedOff ? "sm danger" : "sm", () => {
    if (!armedOff) {
      armedOff = true;
      setMessage("warn",
        "끄면 시청·채팅·후원·구독 달란트 적립이 중지됩니다. " +
        "랭킹과 게시판 지급은 그대로입니다. 한 번 더 누르면 적용됩니다.");
      renderConn();
      return;
    }
    armedOff = false;
    setChat(false);
  });
}

async function setChat(on) {
  const r = await send({ type: "SET_CHAT", enabled: on });
  if (r?.ok) {
    remote = remote ? { ...remote, chat: r.chat } : null;
    setMessage("ok", on
      ? "채팅 연동을 켰습니다. 방송 중이면 곧 수집이 시작됩니다."
      : "채팅 연동을 껐습니다. 기존 잔액은 그대로 유지됩니다.");
  } else {
    setMessage("bad", r?.error ?? "설정을 바꾸지 못했습니다.");
  }
  loadServerStatus();
}

// ---------------------------------------------------------------------------
// 화면 전환
// ---------------------------------------------------------------------------

async function refresh() {
  armedOff = false;
  const s = await send({ type: "STATUS" });
  local = s;
  applyUnit(s?.rewardUnit);

  if (!s?.ok) {
    setState("bad", "오류");
    setMessage("bad", s?.error ?? "상태를 확인하지 못했습니다.");
    return;
  }

  if (!s.loggedIn) {
    $("authView").hidden = false;
    $("mainView").hidden = true;
    remote = null;
    renderConn();
    setState(s.serverReachable === false ? "bad" : "warn",
      s.serverReachable === false ? "서버 연결 안 됨" : "로그인 필요");
    if (s.error) {
      setMessage(s.serverReachable === false ? "bad" : "warn", s.error);
    }
    loadProviders();
    return;
  }

  $("authView").hidden = true;
  $("mainView").hidden = false;

  renderConn();
  renderClaim(s);

  if (s.claimState === "approved") {
    loadServerStatus();
    loadSummary();
  }
}

/** 승인된 경우에만 부른다. 서버가 판정한 연결 상태를 받아 표를 다시 그린다. */
async function loadServerStatus() {
  const r = await send({ type: "GET_STATUS" });
  remote = r?.ok ? r.status : null;
  renderConn();
  updateOverall();
  if (!r?.ok && r?.error && local?.serverReachable !== false) {
    setMessage("warn", `연결 상태를 가져오지 못했습니다: ${r.error}`);
  }
}

/** 위쪽 배지 하나로 요약한다. 가장 급한 문제가 이긴다. */
function updateOverall() {
  const s = local;
  if (!s?.loggedIn) return;

  if (s.serverReachable === false) { setState("bad", "서버 연결 안 됨"); return; }
  if (s.sessionExpired) { setState("bad", "로그인 만료"); return; }

  switch (s.claimState) {
    case "pending": setState("warn", "승인 대기"); return;
    case "rejected": setState("bad", "거절됨"); return;
    case "none": setState("warn", "연결 필요"); return;
  }
  if (s.accountMismatch) { setState("bad", "계정 불일치"); return; }
  if (!s.soopUser) { setState("bad", "SOOP 로그아웃"); return; }

  const overall = remote?.overall;
  if (overall === "bad") { setState("bad", "문제 있음"); return; }
  if (overall === "off") { setState("warn", "일부 꺼짐"); return; }
  if (overall === "warn" || s.lastError) { setState("warn", "확인 필요"); return; }
  setState("ok", "정상");
}

function renderClaim(s) {
  const card = $("claimCard");
  card.hidden = true;
  $("sync").disabled = false;
  updateOverall();

  switch (s.claimState) {
    case "approved":
      if (s.accountMismatch) {
        setMessage("bad",
          `현재 SOOP 계정(${s.soopUser.id})이 승인된 스트리머(${s.approvedBid})와 다릅니다. ` +
          `랭킹이 업로드되지 않습니다.`);
      } else if (!s.soopUser) {
        setMessage("bad", "SOOP에 로그인되어 있지 않습니다.");
      } else if (s.lastError) {
        setMessage("warn", s.lastError.message);
      } else {
        setMessage(null);
      }
      return;

    case "pending":
      setMessage("warn", "관리자 승인을 기다리는 중입니다. 승인되면 자동으로 수집이 시작됩니다.");
      $("sync").disabled = true;
      return;

    case "rejected":
      setMessage("bad", s.rejectedNote
        ? `연결 신청이 거절되었습니다: ${s.rejectedNote}`
        : "연결 신청이 거절되었습니다.");
      showClaimCard(s);
      $("sync").disabled = true;
      return;

    default:
      setMessage(null);
      showClaimCard(s);
      $("sync").disabled = true;
  }
}

function showClaimCard(s) {
  const card = $("claimCard");
  const help = $("claimHelp");
  const btn = $("submitClaim");

  if (!s.soopUser) {
    help.textContent =
      "SOOP에 스트리머 계정으로 로그인한 뒤 신청해 주세요. 로그인한 계정의 아이디로 신청됩니다.";
    btn.disabled = true;
  } else {
    help.textContent =
      `현재 SOOP 로그인 계정 ${s.soopUser.nick} (${s.soopUser.id}) 으로 연결을 신청합니다. ` +
      `관리자 승인 후 수집이 시작됩니다.`;
    btn.disabled = false;
  }
  card.hidden = false;
}

async function loadSummary() {
  const res = await send({ type: "GET_SUMMARY" });
  if (!res?.ok || !res.summary) return;
  $("users").textContent = `${res.summary.users.toLocaleString("ko-KR")}명`;
  $("points").textContent = unitText(`${res.summary.totalPoints.toLocaleString("ko-KR")} 달란트`);
  $("summaryCard").hidden = false;
}

// ---------------------------------------------------------------------------
// 소셜 로그인 버튼
// ---------------------------------------------------------------------------

async function loadProviders() {
  const box = $("socialButtons");
  box.replaceChildren();
  $("socialHelp").hidden = true;

  const res = await send({ type: "OAUTH_PROVIDERS" });
  if (!res?.ok || !res.providers?.length) {
    $("socialHelp").hidden = false;
    return;
  }

  for (const p of res.providers) {
    const btn = document.createElement("button");
    btn.textContent = `${p.label}로 계속하기`;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      setMessage(null);
      const r = await send({ type: "SOCIAL_LOGIN", provider: p.id });
      btn.disabled = false;
      if (r?.ok) refresh();
      else setMessage("bad", r?.error ?? "로그인에 실패했습니다.");
    });
    box.appendChild(btn);
  }
}

// ---------------------------------------------------------------------------
// 동작
// ---------------------------------------------------------------------------

$("recheck").addEventListener("click", async () => {
  const btn = $("recheck");
  btn.disabled = true;
  setMessage(null);
  await refresh();
  btn.disabled = false;
});

$("logout").addEventListener("click", async () => {
  await send({ type: "LOGOUT" });
  setMessage(null);
  remote = null;
  refresh();
});

$("submitClaim").addEventListener("click", async () => {
  const btn = $("submitClaim");
  btn.disabled = true;
  setMessage(null);
  const r = await send({ type: "SUBMIT_CLAIM" });
  btn.disabled = false;
  if (r?.ok) {
    setMessage("ok", `${r.claim.bid} 연결을 신청했습니다. 관리자 승인을 기다려 주세요.`);
    refresh();
  } else {
    setMessage("bad", r?.error ?? "신청에 실패했습니다.");
  }
});

$("sync").addEventListener("click", async () => {
  const btn = $("sync");
  btn.disabled = true;
  btn.textContent = "동기화 중…";
  setMessage(null);

  const res = await send({ type: "SYNC_NOW" });

  btn.textContent = "지금 동기화";
  btn.disabled = false;

  if (res?.ok) {
    setMessage("ok", `랭킹 ${res.batches ?? 0}건을 반영했습니다. 신규 적립 ${res.awarded ?? 0}건.`);
  } else {
    setMessage("bad", res?.error ?? "동기화에 실패했습니다.");
  }
  refresh();
});

$("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

refresh();
