"use strict";

const problems = {
  already_settled: "This request has already been settled. Reload the page.",
  commands_off: "Commands are switched off.",
  limit_reached: "Too many attempts. Wait a minute and try again.",
  not_found: "That code does not work. It may have expired or been used.",
  not_permitted: "This person and car are not set up in the signer.",
  passkey_not_enrolled: "That passkey is not set up for this car.",
  passkey_refused: "The passkey was not accepted. Try again.",
};

const statusLine = document.getElementById("status");

function say(text, problem = false) {
  statusLine.textContent = text;
  statusLine.classList.toggle("problem", problem);
}

function toBytes(text) {
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(plain, (letter) => letter.charCodeAt(0));
}

function toText(buffer) {
  let plain = "";
  for (const byte of new Uint8Array(buffer)) plain += String.fromCharCode(byte);
  return btoa(plain)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function withBytes(items = []) {
  return items.map((item) => ({ ...item, id: toBytes(item.id) }));
}

async function send(address, body) {
  const response = await fetch(address, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) {
    throw new Error(
      problems[answer.error] ?? "Something went wrong. Reload the page.",
    );
  }
  return answer;
}

function explain(error) {
  if (error instanceof DOMException) {
    return error.name === "InvalidStateError"
      ? "This device already has a passkey here."
      : "The passkey was not used. Try again.";
  }
  if (error instanceof TypeError) {
    return "The connection failed. Reload the page to see what happened.";
  }
  return error.message;
}

async function askForPasskey(options) {
  const credential = await navigator.credentials.get({
    publicKey: {
      ...options,
      challenge: toBytes(options.challenge),
      allowCredentials: withBytes(options.allowCredentials),
    },
  });
  const { authenticatorData, clientDataJSON, signature, userHandle } =
    credential.response;
  return {
    id: credential.id,
    rawId: toText(credential.rawId),
    type: credential.type,
    response: {
      authenticatorData: toText(authenticatorData),
      clientDataJSON: toText(clientDataJSON),
      signature: toText(signature),
      ...(userHandle ? { userHandle: toText(userHandle) } : {}),
    },
  };
}

async function makePasskey(options) {
  const credential = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: toBytes(options.challenge),
      user: { ...options.user, id: toBytes(options.user.id) },
      excludeCredentials: withBytes(options.excludeCredentials),
    },
  });
  return {
    id: credential.id,
    rawId: toText(credential.rawId),
    type: credential.type,
    response: {
      attestationObject: toText(credential.response.attestationObject),
      clientDataJSON: toText(credential.response.clientDataJSON),
      transports: credential.response.getTransports?.() ?? [],
    },
  };
}

function watchConfirm(button) {
  const deny = document.querySelector("#deny button");
  const setBusy = (busy) => {
    button.disabled = busy;
    if (deny) deny.disabled = busy;
  };
  button.addEventListener("click", async () => {
    setBusy(true);
    say("Waiting for your passkey.");
    try {
      const response = await askForPasskey(JSON.parse(button.dataset.options));
      say(button.dataset.busy);
      await send(button.dataset.address, response);
      location.reload();
    } catch (error) {
      say(explain(error), true);
      setBusy(false);
      button.focus();
    }
  });
}

function watchEnrol(form) {
  const button = form.querySelector("button");
  // The button starts disabled, so the code is never submitted without this script.
  button.disabled = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    say("Waiting for your device.");
    try {
      const code = form.elements.code.value;
      const name = form.elements.name.value;
      const options = await send("/enroll/options", { code });
      const credential = await makePasskey(options.publicKey);
      await send("/enroll/finish", { code, name, credential });
      form.hidden = true;
      say("Passkey added. You can close this page.");
    } catch (error) {
      say(explain(error), true);
      button.disabled = false;
      button.focus();
    }
  });
}

function watchExpiry(element) {
  // Counts from the time left when the page loaded, so a wrong clock is harmless.
  const end = performance.now() + Number(element.dataset.left) * 1000;
  const update = () => {
    const left = Math.max(0, Math.ceil((end - performance.now()) / 1000));
    const minutes = Math.floor(left / 60);
    const seconds = String(left % 60).padStart(2, "0");
    element.textContent = `In ${minutes}:${seconds}`;
    if (left > 0) return;
    clearInterval(timer);
    if (!confirmButton?.disabled) location.reload();
  };
  const timer = setInterval(update, 1000);
  update();
}

const confirmButton = document.getElementById("confirm");
if (confirmButton) watchConfirm(confirmButton);

const enrolForm = document.getElementById("enrol");
if (enrolForm) watchEnrol(enrolForm);

const expiry = document.getElementById("expires");
if (expiry) watchExpiry(expiry);
