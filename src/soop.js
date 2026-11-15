// SOOP 비공개 API 래퍼.
// 서비스 워커에서 host_permissions 덕분에 세션 쿠키가 자동으로 실린다.

const INFO_URL = "https://afevent2.sooplive.com/api/get_private_info.php";
const RANK_URL = "https://broadstatistic.sooplive.com/api/nonlive_statistic.php";

/** 랭킹 모듈. SOOP 통계 페이지에서 확인한 실제 모듈명. */
export const RANK_MODULES = {
  watch: { module: "RankViewTimeData", label: "참여시간" },
  chat: { module: "RankChatData", label: "채팅입력" },
};

/** 현재 브라우저가 로그인한 SOOP 계정. 비로그인이면 null. */
export async function getLoginUser() {
  const res = await fetch(INFO_URL, { credentials: "include" });
  if (!res.ok) throw new Error(`SOOP 로그인 확인 실패 (HTTP ${res.status})`);
  const data = await res.json();
  const ch = data?.CHANNEL;
  if (Number(ch?.IS_LOGIN) !== 1 || !ch?.LOGIN_ID) return null;
  return { id: ch.LOGIN_ID, nick: ch.LOGIN_NICK ?? "" };
}

/**
 * 스트리머의 시청자 랭킹을 조회한다.
 * SOOP은 상위 100위까지 돌려준다.
 *
 * @param {"watch"|"chat"} kind
 * @param {string} bid    스트리머 SOOP 아이디
 * @param {string} date   YYYY-MM-DD (하루 단위 조회)
 */
export async function fetchRanking(kind, bid, date) {
  const spec = RANK_MODULES[kind];
  if (!spec) throw new Error(`알 수 없는 랭킹 종류: ${kind}`);

  const body = new URLSearchParams({
    szModule: spec.module,
    szMethod: "rank",
    szStartDate: date,
    szEndDate: date,
    szId: bid,
    nPage: "1",
  });

  const res = await fetch(RANK_URL, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`랭킹 조회 실패 (HTTP ${res.status})`);

  const data = await res.json();
  if (Number(data?.result) !== 1) {
    throw new Error(`랭킹 조회 거부됨 (result=${data?.result})`);
  }

  const rows = data?.data?.table?.data ?? [];
  return rows
    .map((r) => ({
      rank: Number(r.rank),
      userId: String(r.user_id ?? "").trim(),
      // "시간:분" 형태. 초 단위가 없으므로 분으로 환산해 보관한다.
      minutes: parseHourMinute(r.cnt),
      raw: String(r.cnt ?? ""),
    }))
    .filter((r) => r.userId && Number.isFinite(r.rank));
}

/** "12:34" → 754. 숫자만 오는 경우(채팅 건수)는 그대로 돌려준다. */
function parseHourMinute(v) {
  const s = String(v ?? "").trim();
  if (!s) return 0;
  if (!s.includes(":")) return Number(s) || 0;
  const [h, m] = s.split(":").map((n) => Number(n) || 0);
  return h * 60 + m;
}

/** SOOP 통계는 전날 데이터를 06시경 확정한다. 그 이전이면 하루 더 뒤로 민다. */
export function latestSettledDate(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - (now.getHours() < 7 ? 2 : 1));
  return d;
}

export function toDateString(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
