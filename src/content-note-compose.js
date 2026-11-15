// SOOP 공식 쪽지 작성 화면의 보조 스크립트.
//
// 직접 API POST는 SOOP의 정상 경로 검증에 막히므로, 게시판에서 만든 일회용
// 초안을 이 화면에만 채운다. 최종 "보내기" 클릭은 사용자가 SOOP 화면에서 한다.

const DRAFT = new URL(location.href).hash.match(/^#sooptalent-draft=([0-9a-f-]{36})$/i)?.[1];

const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

function notice(text, bad = false) {
  const box = document.createElement("div");
  box.textContent = text;
  Object.assign(box.style, {
    margin: "12px 16px 0", padding: "10px 12px", borderRadius: "6px",
    background: bad ? "#fdecea" : "#e7eefc", color: bad ? "#9f1f18" : "#1649b7",
    font: "13px/1.45 Malgun Gothic, sans-serif",
  });
  (document.querySelector(".pop-body") || document.body).prepend(box);
}

function hasRecipient(userId) {
  const hidden = document.querySelector("#txt_to")?.value || "";
  return hidden.split(",").map((id) => id.trim()).includes(userId);
}

async function enterRecipient(userId) {
  // SOOP는 입력 직후 서버 검색을 하고, 검색 결과를 선택할 때만 수신자로 확정한다.
  // Enter를 흉내 내면 검색 전의 선택값을 재사용해 중복 경고 또는 누락이 생긴다.
  const input = document.querySelector(".bootstrap-tagsinput input");
  if (!input) return false;
  input.focus();
  input.value = userId;
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: userId, inputType: "insertText" }));

  for (let i = 0; i < 25; i++) {
    if (hasRecipient(userId)) return true;
    const result = [...document.querySelectorAll(".user-search ul > li")]
      .find((el) => el.textContent?.includes(`(${userId})`));
    if (result) {
      // SOOP이 직접 등록한 클릭 처리기를 한 번만 실행한다.
      result.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      return hasRecipient(userId);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function fillDraft() {
  if (!DRAFT) return;
  history.replaceState(null, "", location.pathname + location.search);

  const res = await send({ type: "CONSUME_NOTE_DRAFT", key: DRAFT });
  if (!res?.ok) {
    notice(`SoopTalent 쪽지 초안을 불러오지 못했습니다: ${res?.error || "다시 시도해 주세요."}`, true);
    return;
  }
  const { userId, content } = res.draft;

  // 쪽지 페이지의 jQuery 초기화와 수신자 검색 완료를 기다린다.
  const recipientAdded = await enterRecipient(userId);
  const textarea = document.querySelector("#txtContent");
  if (!textarea) {
    notice("쪽지 작성 화면을 준비하지 못했습니다. 수신자와 내용을 직접 입력해 주세요.", true);
    return;
  }
  if (content) {
    textarea.value = content;
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true, data: content, inputType: "insertText" }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  }
  textarea.focus();
  notice(recipientAdded
    ? "SoopTalent가 수신자를 지정했습니다. 내용을 작성한 뒤 아래 ‘보내기’를 눌러 주세요."
    : `수신자 ${userId}을(를) 직접 추가한 뒤 내용을 작성하고 아래 ‘보내기’를 눌러 주세요.`,
    !recipientAdded);
}

void fillDraft().catch(() => notice("쪽지 초안을 불러오지 못했습니다. 게시판에서 다시 시도해 주세요.", true));
