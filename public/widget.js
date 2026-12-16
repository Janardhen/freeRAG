/* freerag widget.
 *
 * Drop-in chat overlay for any website. No framework, no build step.
 * Everything renders inside a Shadow DOM so host-page CSS cannot break it
 * (and it cannot break the host page).
 *
 * Usage:
 *   <script src="https://your-server/widget.js"
 *           data-api="https://your-server"
 *           data-title="Ask us anything"
 *           async></script>
 */
(function () {
  const script = document.currentScript;
  const api = (script && script.getAttribute("data-api")) || "";
  const title = (script && script.getAttribute("data-title")) || "Chat";
  const color = (script && script.getAttribute("data-color")) || "#111827";
  const greeting =
    (script && script.getAttribute("data-greeting")) ||
    "Hi! Ask me anything about the documents on this site.";

  const host = document.createElement("div");
  host.id = "freerag";
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });

  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fab {
        position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
        width: 56px; height: 56px; border-radius: 50%; border: none; cursor: pointer;
        background: ${color}; color: #fff; font-size: 24px; box-shadow: 0 8px 24px rgba(0,0,0,.25);
      }
      .panel {
        position: fixed; right: 20px; bottom: 88px; z-index: 2147483000;
        width: min(380px, calc(100vw - 32px)); height: min(540px, calc(100vh - 120px));
        background: #fff; border-radius: 16px; box-shadow: 0 16px 48px rgba(0,0,0,.28);
        display: none; flex-direction: column; overflow: hidden;
      }
      .panel.open { display: flex; }
      .head { background: ${color}; color: #fff; padding: 14px 16px; font-weight: 600; font-size: 15px; }
      .fb { display: flex; gap: 6px; margin-top: 2px; }
      .fb button { border: 1px solid #d1d5db; background: #fff; border-radius: 8px; padding: 2px 8px; cursor: pointer; font-size: 12px; }
      .fb button:disabled { opacity: .45; cursor: default; }
      .msgs { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
      .msg { max-width: 85%; padding: 9px 12px; border-radius: 12px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; }
      .msg.bot { background: #f3f4f6; color: #111827; align-self: flex-start; }
      .msg.user { background: ${color}; color: #fff; align-self: flex-end; }
      .src { font-size: 11px; color: #6b7280; margin-top: 4px; }
      .row { display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e5e7eb; }
      input { flex: 1; border: 1px solid #d1d5db; border-radius: 10px; padding: 10px; font-size: 14px; }
      button.send { background: ${color}; color: #fff; border: none; border-radius: 10px; padding: 0 16px; cursor: pointer; font-size: 14px; }
      button.send:disabled { opacity: .5; }
    </style>
    <button class="fab" aria-label="Open chat">💬</button>
    <div class="panel" role="dialog" aria-label="${title}">
      <div class="head">${title}</div>
      <div class="msgs"></div>
      <div class="row">
        <input type="text" placeholder="Type your question…" aria-label="Your question" />
        <button class="send">Send</button>
      </div>
    </div>`;

  const fab = root.querySelector(".fab");
  const panel = root.querySelector(".panel");
  const msgs = root.querySelector(".msgs");
  const input = root.querySelector("input");
  const sendBtn = root.querySelector(".send");
  let greeted = false;

  function addMsg(text, who, sources) {
    const wrap = document.createElement("div");
    const div = document.createElement("div");
    div.className = "msg " + who;
    div.textContent = text;
    wrap.appendChild(div);
    if (sources && sources.length) {
      const s = document.createElement("div");
      s.className = "src";
      s.textContent = "Sources: " + [...new Set(sources.map((x) => x.source))].join(", ");
      wrap.appendChild(s);
    }
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    msgs.appendChild(wrap);
    msgs.scrollTop = msgs.scrollHeight;
    return div;
  }

  fab.addEventListener("click", () => {
    panel.classList.toggle("open");
    if (panel.classList.contains("open") && !greeted) {
      greeted = true;
      addMsg(greeting, "bot");
    }
    input.focus();
  });

  function addFeedback(question, answerText, wrap) {
    const fb = document.createElement("div");
    fb.className = "fb";
    const up = document.createElement("button");
    up.textContent = "👍";
    const down = document.createElement("button");
    down.textContent = "👎";
    const rate = async (rating) => {
      up.disabled = down.disabled = true;
      try {
        await fetch(api + "/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question, answer: answerText, rating }),
        });
      } catch { /* feedback is best-effort */ }
    };
    up.addEventListener("click", () => rate("up"));
    down.addEventListener("click", () => rate("down"));
    fb.appendChild(up);
    fb.appendChild(down);
    wrap.appendChild(fb);
  }

  async function send() {
    const q = input.value.trim();
    if (!q) return;
    input.value = "";
    addMsg(q, "user");
    sendBtn.disabled = true;
    const bubble = addMsg("Thinking…", "bot");
    const wrap = bubble.parentElement;
    let answerText = "";
    let sources = null;
    try {
      const res = await fetch(api + "/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });
      if (!res.ok || !res.body) throw new Error("stream unavailable");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      bubble.textContent = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const blocks = buf.split("\n\n");
        buf = blocks.pop();
        for (const block of blocks) {
          const ev = /event: (\w+)/.exec(block);
          const dm = /data: (.*)/.exec(block);
          if (!ev || !dm) continue;
          const data = JSON.parse(dm[1]);
          if (ev[1] === "token") {
            answerText += data.text;
            bubble.textContent = answerText;
            msgs.scrollTop = msgs.scrollHeight;
          } else if (ev[1] === "sources") {
            sources = data;
          } else if (ev[1] === "error") {
            throw new Error(data.error || "stream error");
          }
        }
      }
      if (sources && sources.length) {
        const s = document.createElement("div");
        s.className = "src";
        s.textContent =
          "Sources: " + [...new Set(sources.map((x) => x.source))].join(", ");
        wrap.appendChild(s);
      }
      if (answerText) addFeedback(q, answerText, wrap);
    } catch (err) {
      bubble.textContent = answerText || "Sorry — something went wrong. Please try again.";
    } finally {
      sendBtn.disabled = false;
      input.focus();
    }
  }

  sendBtn.addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") send();
  });
})();
