"use strict";

window.showRoyDialog = function (title, fields = [], description = "", ok = "确定") {
  const dialog = document.getElementById("desktop-dialog");
  if (dialog.open) return Promise.resolve(null);
  const body = dialog.querySelector(".dialog-content");
  const inputs = new Map();
  body.replaceChildren();
  document.getElementById("dialog-title").textContent = title;
  document.getElementById("dialog-ok").textContent = ok;
  if (description) {
    const text = document.createElement("p");
    text.id = "dialog-description";
    text.textContent = description;
    body.append(text);
    dialog.setAttribute("aria-describedby", text.id);
  } else {
    dialog.removeAttribute("aria-describedby");
  }
  for (const [key, label, initial, type] of fields) {
    const field = document.createElement("label");
    field.className = "field";
    field.textContent = label;
    const input = document.createElement("input");
    input.type = type || "text";
    input.value = initial ?? "";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.required = !key.endsWith("Optional");
    field.append(input);
    body.append(field);
    inputs.set(key, input);
  }
  const cancel = document.getElementById("dialog-cancel");
  cancel.onclick = () => dialog.close("cancel");
  dialog.returnValue = "";
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      if (dialog.returnValue !== "ok") return resolve(null);
      resolve(Object.fromEntries(Array.from(inputs, ([key, input]) => [key, input.value.trim()])));
    }, {once: true});
    dialog.showModal();
    (inputs.values().next().value || cancel).focus({preventScroll: true});
  });
};
