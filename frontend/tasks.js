"use strict";
/* To-do list (GET/POST /api/tasks). */
function drawTasks(items) {
  const ul = $("t-list"); ul.textContent = "";
  for (const t of [...items.filter((x) => !x.done), ...items.filter((x) => x.done)]) {
    const li = el("li", t.done ? "done" : ""), lab = el("label"), cb = el("input", "chk"), sp = el("span", "", t.text);
    cb.type = "checkbox"; cb.checked = t.done;
    cb.onchange = () => tasks({ action: "toggle", id: t.id, done: cb.checked });
    const x = iconBtn("x", "Delete task: " + t.text, "mini x");
    x.onclick = () => tasks({ action: "delete", id: t.id });
    lab.append(cb, sp); li.append(lab, x); ul.append(li);
  }
}
async function tasks(body) {
  try { drawTasks((await api("/api/tasks", body)).items); $("terr").textContent = ""; }
  catch (e) { $("terr").textContent = e.message; }
}
$("t-in").onkeydown = (e) => {
  const text = e.target.value.trim();
  if (e.key === "Enter" && !e.isComposing && text) { e.target.value = ""; tasks({ action: "add", text }); }
};
api("/api/tasks").then((j) => drawTasks(j.items)).catch((e) => { $("terr").textContent = e.message; });
