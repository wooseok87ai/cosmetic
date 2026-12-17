/* 사진으로 전성분 입력: 휴대폰·컴퓨터 브라우저 안에서 글자를 인식 (사진은 밖으로 보내지 않음) */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const BASE = new URL("vendor/tesseract/", document.baseURI).href;
  let workerP = null;

  function loadScript(src) {
    return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.appendChild(s); });
  }
  async function getWorker(onProgress) {
    if (!workerP) {
      workerP = (async () => {
        if (!window.Tesseract) await loadScript(BASE + "tesseract.min.js");
        return Tesseract.createWorker("kor", 1, {
          workerPath: BASE + "worker.min.js",
          corePath: BASE + "core/",
          langPath: BASE + "lang/",
          gzip: true,
          logger: m => onProgress && onProgress(m),
        });
      })();
      workerP.catch(() => (workerP = null));
    }
    return workerP;
  }

  // 사진을 글자 인식하기 좋게: 흑백, 적당한 크기(가로 약 2000px), 대비 늘리기
  async function prepare(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(3, Math.max(0.5, 2000 / bmp.width));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const img = g.getImageData(0, 0, c.width, c.height); const d = img.data;
    let lo = 255, hi = 0;
    const gray = new Uint8ClampedArray(d.length / 4);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      gray[j] = v; if (v < lo) lo = v; if (v > hi) hi = v;
    }
    const span = Math.max(1, hi - lo);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const v = (gray[j] - lo) * 255 / span; d[i] = d[i + 1] = d[i + 2] = v;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  function status(msg) { $("#ocrStatus").textContent = msg; }

  async function handle(file) {
    if (!file) return;
    $("#ocrFixes").innerHTML = "";
    try {
      status("사진 준비 중…");
      const canvas = await prepare(file);
      status("글자 인식 도구 불러오는 중… (처음 한 번은 몇 초 걸려요)");
      const w = await getWorker(m => {
        if (m.status === "recognizing text") status(`글자 읽는 중… ${Math.round(m.progress * 100)}%`);
      });
      status("글자 읽는 중…");
      const { data } = await w.recognize(canvas);
      const { text, fixes } = window.IA.cleanOcr(data.text);
      if (!text.trim()) { status("글자를 찾지 못했어요. 전성분 부분을 가까이, 밝게 찍어 주세요."); return; }
      $("#ingr").value = text;
      window.IA.run();
      status(`사진에서 읽었어요. 잘못 읽은 곳이 있을 수 있으니 입력칸을 한 번 확인해 주세요.`);
      if (fixes.length) {
        $("#ocrFixes").innerHTML = `<details open><summary>비슷한 성분 이름으로 자동으로 고친 곳 ${fixes.length}개</summary><ul>${
          fixes.map(([a, b]) => `<li><s>${esc(a)}</s> → <b>${esc(b)}</b></li>`).join("")}</ul></details>`;
      }
    } catch (e) {
      console.error(e);
      status("글자 인식에 실패했어요. 다시 시도하거나 전성분을 직접 붙여넣어 주세요.");
    }
  }
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  $("#btnPhoto").addEventListener("click", () => $("#photo").click());
  $("#photo").addEventListener("change", ev => { handle(ev.target.files[0]); ev.target.value = ""; });
  window.IA_OCR = { handle, prepare };
})();
