// SoopTalent 서비스 워커.
//
//   1. 하루 한 번 시청자 랭킹을 조회해 서버로 올린다
//   2. 게시판/댓글 달란트 버튼의 요청을 서버로 중계한다
//   3. 로그인·가입·소셜 로그인·연결 신청을 처리한다
//
// 채팅 수집은 서버가 직접 한다. 브라우저가 꺼져 있어도 이어져야 하기 때문이다.

import { getConfig, setConfig, clearSession, serverFetch, ApiError, SERVER_URL } from "./config.js";
import { fetchRanking, getLoginUser, latestSettledDate, toDateString, RANK_MODULES } from "./soop.js";

const SYNC_ALARM = "dailyRankSync";
const SYNC_PERIOD_MINUTES = 1440;
const NOTE_DRAFT_PREFIX = "noteDraft:";
const NOTE_WRITE_URL = "https://note.sooplive.com/app/index.php?page=write";
// 브라우저가 며칠 꺼져 있어도 메워지도록 넉넉히 되돌아본다.
// 멱등키가 있으므로 같은 날을 여러 번 올려도 중복 적립되지 않는다.
const BACKFILL_DAYS = 7;

// ---------------------------------------------------------------------------
// 알람
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => ensureAlarm());
chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  runSync("startup");
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM) runSync("alarm");
});

async function ensureAlarm() {
  if (!(await chrome.alarms.get(SYNC_ALARM))) {
    chrome.alarms.create(SYNC_ALARM, { delayInMinutes: 1, periodInMinutes: SYNC_PERIOD_MINUTES });
  }
}

// ---------------------------------------------------------------------------
// 랭킹 동기화
// ---------------------------------------------------------------------------

async function runSync(trigger) {
  const { token } = await getConfig();
  if (!token) return { ok: false, reason: "not-logged-in" };

  // 서버가 판단한 소유자를 받는다. 확장이 정하지 않는다.
  let me;
  try {
    me = await serverFetch("/api/me");
  } catch (e) {
    return fail(e.message);
  }
  if (!me.approvedBid) {
    return { ok: false, reason: "not-approved" };
  }

  // 브라우저가 다른 SOOP 계정으로 로그인돼 있으면 엉뚱한 데이터를 올리게 된다.
  // 실제 운영에서 가장 흔한 사고이므로 여기서 막고 명시적으로 알린다.
  let soop;
  try {
    soop = await getLoginUser();
  } catch (e) {
    return fail(`SOOP 로그인 상태를 확인하지 못했습니다: ${e.message}`);
  }
  if (!soop) {
    return fail("SOOP에 로그인되어 있지 않습니다. 로그인 후 다시 시도해 주세요.", true);
  }
  if (soop.id !== me.approvedBid) {
    return fail(
      `SOOP 로그인 계정(${soop.id})이 승인된 스트리머(${me.approvedBid})와 다릅니다. ` +
        `랭킹을 올리지 않았습니다.`, true);
  }

  const payload = [];
  const problems = [];
  for (const date of recentDates(BACKFILL_DAYS)) {
    for (const kind of Object.keys(RANK_MODULES)) {
      try {
        const rows = await fetchRanking(kind, me.approvedBid, date);
        if (rows.length) payload.push({ date, kind, rows });
      } catch (e) {
        problems.push(`${date} ${RANK_MODULES[kind].label}: ${e.message}`);
      }
    }
  }

  if (payload.length === 0) {
    return fail(problems.length
      ? `랭킹을 가져오지 못했습니다. ${problems[0]}`
      : "올릴 랭킹 데이터가 없습니다.");
  }

  try {
    // 대상은 서버가 세션에서 정한다. 페이로드에 아이디를 넣지 않는다.
    const result = await serverFetch("/api/rank/ingest", {
      method: "POST", body: { batches: payload },
    });
    await setConfig({
      lastSync: { at: Date.now(), trigger, sets: payload.length, problems },
      lastError: null,
    });
    return { ok: true, ...result };
  } catch (e) {
    return fail(e.message);
  }
}

async function fail(message, notify = false) {
  await setConfig({ lastError: { at: Date.now(), message } });
  if (notify) notifyOnce(message);
  return { ok: false, error: message };
}

// 같은 문제로 매일 알림이 쌓이지 않도록 하루 한 번만 띄운다.
let lastNotifiedAt = 0;
function notifyOnce(message) {
  const DAY = 24 * 60 * 60 * 1000;
  if (Date.now() - lastNotifiedAt < DAY) return;
  lastNotifiedAt = Date.now();
  chrome.notifications.create({
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: "SoopTalent",
    message,
  });
}

function recentDates(n) {
  const out = [];
  const base = latestSettledDate();
  for (let i = 0; i < n; i++) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    out.push(toDateString(d));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 인증
// ---------------------------------------------------------------------------

/**
 * 소셜 로그인. chrome.identity.launchWebAuthFlow가 제공자 화면을 띄우고,
 * 서버 콜백이 확장 주소(#token=...)로 되돌려준다.
 */
async function socialLogin(provider) {
  const redirectUri = chrome.identity.getRedirectURL();
  const authUrl =
    `${SERVER_URL}/api/oauth/${encodeURIComponent(provider)}/start` +
    `?redirect_uri=${encodeURIComponent(redirectUri)}`;

  const resultUrl = await chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
  if (!resultUrl) throw new ApiError("로그인이 취소되었습니다.", 0);

  const params = new URLSearchParams(new URL(resultUrl).hash.replace(/^#/, ""));
  const error = params.get("error");
  if (error) throw new ApiError(error, 0);
  const token = params.get("token");
  if (!token) throw new ApiError("서버가 토큰을 돌려주지 않았습니다.", 0);
  await setConfig({ token, lastError: null });
  await ensureAlarm();
  return { ok: true, email: params.get("email") ?? "" };
}

// ---------------------------------------------------------------------------
// 메시지 처리
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handleMessage(msg)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code }));
  return true; // 비동기 응답
});

async function handleMessage(msg) {
  switch (msg?.type) {
    case "STATUS":
      return status();

    case "SOCIAL_LOGIN":
      return socialLogin(msg.provider);

    case "OAUTH_PROVIDERS":
      return { ok: true, providers: await serverFetch("/api/oauth/providers", { auth: false }) };

    case "LOGOUT":
      try {
        await serverFetch("/api/logout", { method: "POST" });
      } catch {
        // 서버가 죽어 있어도 로컬 세션은 지운다
      }
      await clearSession();
      return { ok: true };

    case "SUBMIT_CLAIM": {
      // 신청할 아이디는 현재 SOOP 로그인 계정에서 가져온다.
      const soop = await getLoginUser();
      if (!soop) throw new ApiError("먼저 SOOP에 로그인해 주세요.", 0);
      return {
        ok: true,
        claim: await serverFetch("/api/claim", {
          method: "POST", body: { bid: soop.id, nick: soop.nick },
        }),
      };
    }

    case "SYNC_NOW":
      return runSync("manual");

    case "GET_SUMMARY":
      return { ok: true, summary: await serverFetch("/api/summary") };

    // 연결 상태. 판정과 문구는 서버가 정한 것을 그대로 쓴다 —
    // 대시보드와 확장이 같은 상황을 다르게 부르면 안 된다.
    case "GET_STATUS":
      return { ok: true, status: await serverFetch("/api/status") };

    case "SET_CHAT":
      return {
        ok: true,
        chat: await serverFetch("/api/collector/chat", {
          method: "PUT", body: { enabled: Boolean(msg.enabled) },
        }),
      };

    case "GET_RULES":
      return { ok: true, rules: await serverFetch("/api/rules") };

    case "SAVE_RULES":
      return { ok: true, rules: await serverFetch("/api/rules", { method: "PUT", body: msg.rules }) };

    case "RESET_RULES":
      return { ok: true, rules: await serverFetch("/api/rules/reset", { method: "POST" }) };

    // 게시판/댓글 달란트 버튼 (기능 ⑥⑦)
    case "AWARD":
      return {
        ok: true,
        result: await serverFetch("/api/award", {
          method: "POST",
          body: {
            userId: msg.userId,
            kind: msg.kind,          // "board_post" | "board_comment"
            refId: msg.refId,        // 멱등키 — 같은 글에 두 번 줄 수 없다
            amount: msg.amount ?? null,
            // 지급 내역에서 원문을 바로 확인할 수 있게 게시판 문맥도 함께 보낸다.
            url: msg.url ?? "",
            title: msg.title ?? "",
            excerpt: msg.excerpt ?? "",
          },
        }),
      };

    case "AWARD_STATUS":
      return {
        ok: true,
        awarded: await serverFetch(
          `/api/award/status?refIds=${encodeURIComponent(msg.refIds.join(","))}`),
      };

    // 쪽지는 스트리머가 버튼을 눌렀을 때만 한 통씩 나간다 (자동 발송 없음).
    case "OPEN_NOTE_COMPOSE":
      return openNoteCompose(msg.userId, msg.content);

    // SOOP 페이지에 주입된 보조 스크립트만, URL 해시의 일회용 키로 초안을 가져간다.
    // 초안은 꺼내는 즉시 지워서 방문 기록·스토리지에 쪽지 내용이 남지 않게 한다.
    case "CONSUME_NOTE_DRAFT":
      return consumeNoteDraft(msg.key);

    default:
      throw new ApiError(`알 수 없는 요청: ${msg?.type}`, 0);
  }
}

/**
 * SOOP는 확장 프로그램의 API 직접 POST를 "정상적인 경로가 아님"으로 차단한다.
 * 따라서 수신자·본문만 준비해 공식 쪽지 작성 화면을 열고, 최종 전송은 반드시
 * 스트리머가 SOOP 화면의 보내기 버튼으로 한다. 자동 발송도 막을 수 있다.
 */
async function openNoteCompose(userId, content) {
  const to = String(userId ?? "").trim();
  const body = String(content ?? "").trim();
  if (!to) throw new ApiError("받는 사람을 지정해 주세요.", 400);

  const key = crypto.randomUUID();
  const storageKey = NOTE_DRAFT_PREFIX + key;
  await chrome.storage.session.set({ [storageKey]: { userId: to, content: body, at: Date.now() } });
  try {
    await chrome.tabs.create({ url: `${NOTE_WRITE_URL}#sooptalent-draft=${encodeURIComponent(key)}` });
  } catch (e) {
    await chrome.storage.session.remove(storageKey);
    throw e;
  }
  return { ok: true };
}

async function consumeNoteDraft(key) {
  if (typeof key !== "string" || !/^[0-9a-f-]{36}$/i.test(key)) {
    throw new ApiError("유효하지 않은 쪽지 초안입니다.", 400);
  }
  const storageKey = NOTE_DRAFT_PREFIX + key;
  const saved = await chrome.storage.session.get(storageKey);
  const draft = saved[storageKey];
  await chrome.storage.session.remove(storageKey);
  if (!draft || Date.now() - Number(draft.at) > 5 * 60 * 1000) {
    throw new ApiError("쪽지 초안이 만료되었습니다. 게시판에서 다시 시도해 주세요.", 404);
  }
  return { ok: true, draft: { userId: String(draft.userId), content: String(draft.content) } };
}

/** 화면을 그리는 데 필요한 상태를 한 번에 모은다. */
async function status() {
  const cfg = await getConfig();

  let soopUser = null;
  let soopError = null;
  try {
    soopUser = await getLoginUser();
  } catch (e) {
    soopError = e.message;
  }

  const base = {
    ok: true,
    serverUrl: cfg.serverUrl,
    loggedIn: false,
    // null은 "아직 확인 안 함"이다. 주소도 없는데 "연결 끊김"이라 할 수는 없다.
    serverReachable: null,
    sessionExpired: false,
    soopUser,
    soopError,
    lastSync: cfg.lastSync,
    lastError: cfg.lastError,
  };

  if (!cfg.token) return base;

  try {
    const me = await serverFetch("/api/me");
    const approved = me.approvedBid ?? "";
    const pending = (me.claims ?? []).find((c) => c.status === "pending");
    const rejected = (me.claims ?? []).find((c) => c.status === "rejected");

    return {
      ...base,
      serverReachable: true,
      loggedIn: true,
      email: me.email,
      isAdmin: me.isAdmin,
      linkedProviders: me.linkedProviders ?? [],
      approvedBid: approved,
      rewardUnit: me.rewardUnit || "달란트",
      rewardUnitConfigured: Boolean(me.rewardUnitConfigured),
      claims: me.claims ?? [],
      claimState: approved ? "approved" : pending ? "pending" : rejected ? "rejected" : "none",
      rejectedNote: rejected?.note ?? "",
      accountMismatch: Boolean(soopUser && approved && soopUser.id !== approved),
    };
  } catch (e) {
    // 실패 이유를 갈라 둔다. "서버가 안 뜸"과 "세션 만료"는 할 일이 다르다.
    // status 0은 fetch 자체가 실패한 것 — 주소가 틀렸거나 서버가 꺼져 있다.
    return {
      ...base,
      error: e.message,
      serverReachable: e.status !== 0,
      sessionExpired: e.status === 401,
    };
  }
}
