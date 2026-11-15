// 확장 설정 저장소.
//
// 서비스 주소는 배포본에 고정한다. 사용자가 다른 서버를 넣어 세션 토큰을
// 전송하는 일을 막고, 스트리머가 처음 설치할 때 주소를 입력할 필요도 없앤다.
// SOOP 아이디는 서버가 세션에서 판단하므로 로컬에 저장하지 않는다.

export const SERVER_URL = "https://soop-talent.cagea1.com";

const KEYS = ["token", "lastSync", "lastError"];

export async function getConfig() {
  const c = await chrome.storage.local.get(KEYS);
  return {
    serverUrl: SERVER_URL,
    token: c.token ?? "",
    lastSync: c.lastSync ?? null,
    lastError: c.lastError ?? null,
  };
}

export async function setConfig(patch) {
  await chrome.storage.local.set(patch);
}

export async function clearSession() {
  await chrome.storage.local.remove(["token", "lastSync", "lastError"]);
}

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 서버 호출 공통 래퍼. 인증 헤더를 붙이고 오류를 사람이 읽을 문장으로 바꾼다. */
export async function serverFetch(path, { method = "GET", body, auth = true } = {}) {
  const { token } = await getConfig();
  if (auth && !token) throw new ApiError("로그인이 필요합니다.", 401);

  let res;
  try {
    res = await fetch(SERVER_URL + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      `SoopTalent 서버(${SERVER_URL})에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.`, 0);
  }

  if (res.status === 204) return null;

  let data = null;
  try {
    data = await res.json();
  } catch {
    // 본문이 없거나 JSON이 아닌 경우
  }

  if (!res.ok) {
    // 세션이 끊겼으면 로컬 토큰도 지워 화면이 로그인 상태로 남지 않게 한다.
    if (res.status === 401) await clearSession();
    throw new ApiError(
      data?.error ?? `서버 오류 (HTTP ${res.status})`, res.status, data?.code);
  }
  return data;
}
