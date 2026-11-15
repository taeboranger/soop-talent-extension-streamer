// 방송국 게시판에 달란트 지급 버튼을 붙인다 (기능 ⑥⑦).
//
// 설계 원칙: **작성자 ID는 DOM에서 읽지 않는다.**
// 방송국 페이지에는 유저 ID를 담은 속성이 전혀 없고, 클래스명도 빌드마다 바뀌는
// 해시가 섞여 있다. 그래서 유저 ID와 글 번호는 전부 API에서 가져오고,
// DOM은 "버튼을 어디에 끼울지" 찾는 데만 쓴다.
// UI가 바뀌면 버튼이 안 보일 뿐, 엉뚱한 사람에게 달란트가 가지 않는다.
//
// DOM 탐색은 CSS Modules의 접두사(`CommentItem_reaction__해시`)로 한다.
// 접두사는 소스의 컴포넌트·클래스 이름에서 나오므로 해시보다 훨씬 오래간다.

const MARK = "data-sooptalent";
const API = "https://api-channel.sooplive.com/v1.1/channel";
let rewardUnit = "달란트";

const send = (msg) =>
  new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

// 오류를 title 속성에만 숨기면 모바일·터치 환경에서는 원인을 볼 수 없다.
// 한 번에 하나만, 짧게 보여 줘 SOOP의 원래 화면을 가리지 않는다.
function toast(text, tone = "bad") {
  let node = document.querySelector(".sooptalent-toast");
  if (!node) {
    node = document.createElement("div");
    node.className = "sooptalent-toast";
    node.setAttribute("role", "status");
    document.body.appendChild(node);
  }
  node.dataset.tone = tone;
  node.textContent = text;
  node.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("show"), 5000);
}

/** CSS Modules 접두사로 요소를 찾는다. */
function byPrefix(prefix, root = document) {
  return [...root.querySelectorAll("[class]")].filter((el) =>
    String(el.className).split(/\s+/).some((c) => c.startsWith(prefix + "__")));
}
const firstByPrefix = (prefix, root = document) => byPrefix(prefix, root)[0] ?? null;

function parseLocation() {
  const m = location.pathname.match(/^\/station\/([^/]+)\/post\/(\d+)/);
  return m ? { bid: m[1], titleNo: m[2] } : null;
}

const postURL = (loc) => `https://www.sooplive.com/station/${loc.bid}/post/${loc.titleNo}`;

async function apiGet(path) {
  const res = await fetch(`${API}${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// 버튼
// ---------------------------------------------------------------------------

function makeButton({ label, doneLabel, userId, nickname, refId, kind, done, meta, slot }) {
  const btn = document.createElement("button");
  btn.className = "sooptalent-award";
  btn.type = "button";

  const paint = (state, text) => {
    btn.dataset.state = state;
    btn.textContent = text;
    btn.disabled = state !== "ready";
  };
  paint(done ? "done" : "ready", done ? doneLabel : label);
  btn.title = done
    ? `${rewardUnit} 지급 완료`
    : `${userId} 님에게 ${rewardUnit} 지급`;

  // 이미 지급한 대상에게도 쪽지는 보낼 수 있어야 한다 (다시 지급은 막혀 있으므로).
  if (done && slot) addNoteButton(slot, { userId, nickname, kind, meta, amount: null });

  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    paint("busy", "지급 중…");

    let res;
    try {
      res = await send({ type: "AWARD", userId, kind, refId, ...meta });
    } catch {
      res = { ok: false, error: "확장 프로그램과 통신하지 못했습니다. 페이지를 새로고침해 주세요." };
    }

    if (res?.ok) {
      paint("done", res.result?.duplicate ? doneLabel : `+${res.result.amount}`);
      btn.title = `${userId} 님에게 지급 완료`;
      if (slot) {
        addNoteButton(slot, { userId, nickname, kind, meta, amount: res.result?.amount });
      }
    } else {
      paint("error", "실패");
      btn.title = res?.error ?? "지급에 실패했습니다.";
      toast(`${rewardUnit} 지급 실패: ${btn.title}`);
      // 일시적 오류일 수 있으므로 잠시 후 다시 누를 수 있게 되돌린다.
      setTimeout(() => paint("ready", label), 4000);
    }
  });
  return btn;
}

// ---------------------------------------------------------------------------
// 쪽지 — 지급한 뒤에만, 누를 때만 나간다
// ---------------------------------------------------------------------------

/**
 * 쪽지 버튼을 지급 버튼 옆에 붙인다.
 *
 * 자동으로 보내지 않는다. 스트리머가 문구를 확인하고 누를 때만 한 통 나간다.
 * 지급할 때마다 자동 발송하면 받는 쪽 쪽지함이 차고, 대량 발송은
 * 스팸으로 판정돼 스트리머 계정이 제재될 수 있다.
 */
function noteText(value, max = 300) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function defaultNoteContent(ctx) {
  const amount = Number(ctx.amount);
  const isComment = ctx.kind === "board_comment";
  const lines = [
    Number.isFinite(amount) && amount > 0 ? `${amount} ${rewardUnit} 지급 안내` : `${rewardUnit} 지급 안내`,
    isComment ? "게시글 댓글 참여로 지급되었습니다." : "게시글 작성으로 지급되었습니다.",
  ];
  const title = noteText(ctx.meta?.title, 160);
  const excerpt = noteText(ctx.meta?.excerpt);
  const url = String(ctx.meta?.url ?? "").trim();
  if (title) lines.push(`게시글: ${title}`);
  if (isComment && excerpt) lines.push(`댓글: ${excerpt}`);
  if (url) lines.push(`링크: ${url}`);
  return lines.join("\n");
}

function addNoteButton(slot, ctx) {
  if (slot.querySelector(".sooptalent-note")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "sooptalent-award sooptalent-note";
  btn.dataset.state = "ready";
  btn.textContent = "쪽지";
  btn.title = `${ctx.nickname || ctx.userId} 님에게 쪽지를 보냅니다.`;

  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();

    btn.disabled = true;
    btn.dataset.state = "busy";
    btn.textContent = "여는 중…";

    let res;
    try {
      // 프롬프트는 띄우지 않는다. 지급 사유·원문 링크까지 본문에 채워
      // 시청자가 왜 달란트를 받았는지 바로 확인할 수 있게 한다.
      const content = defaultNoteContent(ctx);
      res = await send({ type: "OPEN_NOTE_COMPOSE", userId: ctx.userId, content });
    } catch {
      res = { ok: false, error: "확장 프로그램과 통신하지 못했습니다. 페이지를 새로고침해 주세요." };
    }

    if (res?.ok) {
      // 최종 전송은 SOOP의 공식 작성 화면에서 스트리머가 직접 누른다.
      // 여기서 완료로 잠그면 전송 전에도 재시도할 수 없어 오해를 낳는다.
      btn.dataset.state = "ready";
      btn.disabled = false;
      btn.textContent = "쪽지";
      btn.title = "SOOP 쪽지 작성 창을 열었습니다. 그 창에서 보내기를 눌러 주세요.";
      toast("SOOP 쪽지 작성 창을 열었습니다. 내용을 확인한 뒤 그 창에서 보내기를 눌러 주세요.", "ok");
    } else {
      btn.dataset.state = "error";
      btn.textContent = "실패";
      btn.title = res?.error ?? "쪽지를 보내지 못했습니다.";
      toast(`쪽지 전송 실패: ${btn.title}`);
      setTimeout(() => {
        btn.dataset.state = "ready";
        btn.textContent = "쪽지";
        btn.disabled = false;
      }, 4000);
    }
  });

  slot.appendChild(btn);
}

// ---------------------------------------------------------------------------
// 게시글 — 추천 버튼 옆에 붙인다
// ---------------------------------------------------------------------------

function injectPostButton(post, loc, awarded) {
  if (!post?.userId) return;
  if (document.querySelector(`[${MARK}="post"]`)) return;

  // 추천·공유 버튼이 모인 줄.
  const host = firstByPrefix("Reaction_actionButtonWrapper");
  if (!host) return;

  const wrap = document.createElement("span");
  wrap.className = "sooptalent-slot";
  wrap.setAttribute(MARK, "post");
  wrap.appendChild(makeButton({
    label: `${rewardUnit} 주기`,
    doneLabel: "지급 완료",
    userId: post.userId,
    nickname: String(post.userNick ?? ""),
    refId: String(loc.titleNo),
    kind: "board_post",
    done: awarded.has(String(loc.titleNo)),
    meta: {
      url: postURL(loc),
      title: String(post.titleName ?? ""),
    },
    slot: wrap,
  }));

  // 개추 버튼 묶음 **안쪽**에 넣는다.
  //
  // 이 줄은 왼쪽(개추)과 오른쪽(공유)으로 갈라지므로, 개추 묶음의 형제로 넣으면
  // 오른쪽 공유 쪽으로 밀려난다. 실제 좌표로 확인한 결과
  // 형제로 넣으면 x=1774(공유 옆), 묶음 안에 넣으면 x=1029(개추 옆)였다.
  //
  // 접두사 비교에 "__"를 붙이므로 Reaction_actionButtonWrapper 는 걸리지 않는다.
  const upGroup = byPrefix("Reaction_actionButton", host)
    .find((el) => el.parentElement === host);
  if (upGroup) upGroup.appendChild(wrap);
  else host.prepend(wrap);
}

// ---------------------------------------------------------------------------
// 댓글 — 답글 버튼 옆에 붙인다
// ---------------------------------------------------------------------------

/**
 * DOM 댓글과 API 댓글을 잇는다.
 * DOM에는 유저 ID가 없으므로 **닉네임 + 작성시각**으로 대조한다.
 * 초 단위까지 같은 닉네임이 겹칠 일은 사실상 없다.
 */
function commentKey(nick, regDate) {
  return `${String(nick).trim()}|${String(regDate).trim()}`;
}

function injectCommentButtons(comments, loc, awarded) {
  if (!comments.length) return;

  const byKey = new Map();
  for (const c of comments) {
    byKey.set(commentKey(c.userNick, c.regDate), c);
  }

  for (const box of byPrefix("CommentItem_comment")) {
    // 댓글 하나의 컨테이너만 고른다 (내부 래퍼가 같은 접두사를 갖는 경우 제외)
    const reaction = firstByPrefix("CommentItem_reaction", box);
    if (!reaction) continue;
    if (reaction.querySelector(`[${MARK}]`)) continue;

    const nick = firstByPrefix("CommentItem_nickname", box)?.innerText ?? "";
    const date = firstByPrefix("CommentItem_registerDate", box)?.innerText ?? "";
    const record = byKey.get(commentKey(nick, date));
    if (!record?.userId) continue;

    const refId = String(record.commentNo ?? record.pCommentNo);
    const slot = document.createElement("span");
    slot.className = "sooptalent-slot";
    slot.setAttribute(MARK, `c${refId}`);
    slot.appendChild(makeButton({
      label: rewardUnit,
      doneLabel: "지급됨",
      userId: record.userId,
      nickname: String(record.userNick ?? ""),
      refId,
      kind: "board_comment",
      done: awarded.has(refId),
      meta: {
        url: postURL(loc),
        title: document.title.replace(/\s*\|\s*SOOP\s*$/, ""),
        excerpt: String(record.comment ?? ""),
      },
      slot,
    }));
    reaction.appendChild(slot);
  }
}

// ---------------------------------------------------------------------------
// 주입
// ---------------------------------------------------------------------------

let currentKey = null;
let injecting = false;

async function inject() {
  const loc = parseLocation();
  if (!loc) return;
  if (injecting) return;

  const key = `${loc.bid}/${loc.titleNo}`;
  // 댓글은 나중에 그려지므로, 같은 글이어도 아직 안 붙은 댓글이 있으면 계속 시도한다.
  const pending = byPrefix("CommentItem_comment").some(
    (box) => firstByPrefix("CommentItem_reaction", box)
      && !firstByPrefix("CommentItem_reaction", box).querySelector(`[${MARK}]`));
  if (key === currentKey && !pending && document.querySelector(`[${MARK}="post"]`)) return;

  const status = await send({ type: "STATUS" });
  // 로그인·승인 전에는 조용히 아무것도 하지 않는다.
  if (!status?.ok || !status.loggedIn || status.claimState !== "approved") return;
  rewardUnit = status.rewardUnit || "달란트";

  injecting = true;
  try {
    const [postRes, commentRes] = await Promise.all([
      apiGet(`/${loc.bid}/post/${loc.titleNo}`),
      apiGet(`/${loc.bid}/post/${loc.titleNo}/comment?page=1&orderBy=reg_date&cCommentNo=0`),
    ]);

    const post = postRes?.data ?? postRes;
    const comments = (commentRes?.data ?? []).map((c) => ({
      commentNo: c.pCommentNo,
      userId: c.userId,
      userNick: c.userNick,
      comment: c.comment,
      regDate: c.regDate,
    }));

    // 이미 지급한 대상을 한 번에 조회해 버튼 상태를 정확히 그린다.
    const refIds = [String(loc.titleNo), ...comments.map((c) => String(c.commentNo))];
    const awardedRes = await send({ type: "AWARD_STATUS", refIds });
    const awarded = new Set(awardedRes?.ok ? awardedRes.awarded : []);

    // 게시글 버튼은 본인 방송국에서만 의미가 있다.
    if (status.approvedBid === loc.bid) {
      injectPostButton(post, loc, awarded);
    }
    // 댓글은 어느 방송국이든 지급할 수 있다.
    injectCommentButtons(comments, loc, awarded);

    currentKey = key;
  } catch (e) {
    console.debug("[SoopTalent] 버튼 주입 실패:", e.message);
  } finally {
    injecting = false;
  }
}

// ---------------------------------------------------------------------------
// SPA 대응
// ---------------------------------------------------------------------------

let lastPath = location.pathname;
let timer = null;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(inject, 400);
}

new MutationObserver(() => {
  if (location.pathname !== lastPath) {
    lastPath = location.pathname;
    currentKey = null;
    document.querySelectorAll(`[${MARK}]`).forEach((el) => el.remove());
  }
  schedule();
}).observe(document.documentElement, { childList: true, subtree: true });

window.addEventListener("popstate", () => { currentKey = null; schedule(); });
schedule();
