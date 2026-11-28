function page(title, content) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · DuoShip</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: #f8f9fb; color: #0f172a; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif }
  main { width: min(100%, 400px); padding: clamp(20px, 6vw, 32px); background: white;
    border: 1px solid #e5eaf1; border-radius: 15px; box-shadow: 0 12px 32px #0f172a0d }
  header { display: flex; align-items: center; gap: 10px; font-weight: 700; margin-bottom: 24px }
  header span { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px;
    background: #1d4ed8; color: white }
  h1 { font-size: 24px; line-height: 1.3; letter-spacing: -.025em; margin: 0 }
  h1 [lang] { display: block; font-size: 17px; font-weight: 600; letter-spacing: normal; color: #475569; margin-top: 4px }
  p { color: #475569; margin: 14px 0 }
  label { display: block; font-size: 14px; font-weight: 600; margin: 23px 0 6px }
  input, button, a { font: inherit; border-radius: 8px }
  input { width: 100%; min-height: 44px; padding: 8px 10px; border: 1px solid #cbd5e1; color: inherit }
  :focus-visible { outline: 2px solid #1d4ed8; outline-offset: 3px }
  button, a { display: inline-block; padding: 9px 13px; text-decoration: none; background: #1d4ed8;
    color: #fff; font-weight: 600; border: 1px solid transparent; cursor: pointer }
  button:hover, a:hover { background: #1e40af }
  .login button { width: 100%; margin-top: 14px }
  .error { padding: 9px 12px; border-radius: 8px; color: #991b1b; background: #fef2f2; font-size: 14px }
  .offline-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 22px }
  .offline-actions button { background: white; color: #475569; border-color: #cbd5e1 }
  .offline-actions button:hover { background: #f1f5f9 }
</style>
<main>
  <header translate="no"><span aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none">
    <path d="M4 17L10 6L14 13L17 8L20 17H4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="17" cy="5" r="2" fill="currentColor"/>
  </svg></span>DuoShip</header>
  ${content}
</main>
</html>`;
}

function escapeAttribute(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

export function loginPage(basePath, status = 200, username) {
  const messages = {
    401: ["Check your username and password, then try again.", "请核对账号和密码后重试。"],
    429: ["Too many attempts. Try again in a few minutes.", "尝试次数过多，请稍等几分钟再试。"],
    413: ["Your sign-in details are too long. Check both fields and try again.", "登录信息过长，请核对账号和密码后重试。"],
    400: ["Enter your username and password, then try again.", "请输入账号和密码后重试。"],
  };
  const error = messages[status];
  const usernameValue = typeof username === "string" ? ` value="${escapeAttribute(username)}"` : "";
  const errorReference = error ? 'aria-describedby="login-error"' : "";
  return page("Sign in", `
  <h1>Sign in <span lang="zh-CN">登录工作台</span></h1>
  <form class="login" method="post" action="${basePath}/auth/login">
    <label for="username">Username <span lang="zh-CN">账号</span></label>
    <input id="username" name="username" type="text" autocomplete="username"
      autocapitalize="off" spellcheck="false" maxlength="64"${usernameValue} ${errorReference} required>
    <label for="password">Password <span lang="zh-CN">密码</span></label>
    <input id="password" name="password" type="password" autocomplete="current-password"
      maxlength="1024" ${errorReference} required>
    ${error ? `<p class="error" id="login-error" role="alert">${error[0]}<br><span lang="zh-CN">${error[1]}</span></p>` : ""}
    <button type="submit">Sign in <span lang="zh-CN">登录</span></button>
  </form>`);
}

export function offlinePage(basePath) {
  return page("Workbench Host Offline", `
  <h1>Workbench Host Offline <span lang="zh-CN">本机工作台离线</span></h1>
  <p>Keep DuoShip running on the host computer, then try again.<br>
    <span lang="zh-CN">请确认主机上的 DuoShip 正在运行，然后重试。</span></p>
  <div class="offline-actions">
    <a href="${basePath}/">Try again <span lang="zh-CN">重试</span></a>
    <form method="post" action="${basePath}/auth/logout">
      <button type="submit">Sign out <span lang="zh-CN">退出登录</span></button>
    </form>
  </div>`);
}

export function sendPage(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(body);
}
