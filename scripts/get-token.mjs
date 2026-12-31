/**
 * Walk the Mendeley OAuth authorization-code flow once and write token.json.
 *
 *   node scripts/get-token.mjs <client_id> <client_secret>
 *
 * The two arguments come from your own app registration at
 * https://dev.mendeley.com/myapps.html — there is no shared credential for
 * this project, so everyone has to register their own.
 *
 * The redirect URI is http://localhost:8080/, which never needs to be
 * reachable: after you approve, the browser simply fails to load it and the
 * `code` you need stays in the address bar.  Paste that code back in here.
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { root, UA } from './_shared.mjs'

const REDIRECT = 'http://localhost:8080/'
const TOKEN_URL = 'https://api.mendeley.com/oauth/token'
const AUTH_URL = 'https://api.mendeley.com/oauth/authorize'
/** AbortSignal.timeout bounds the clock, not the body: a 200 answer can still
 *  be a multi-megabyte HTML error page. The token answer is five small
 *  fields, so check the decoded length before JSON.parse and before writing
 *  it into token.json. Same UTF-16-unit ceiling as scripts/check-api.mjs.
 *  [推断] */
const MAX_TOKEN_BODY = 1024 * 1024

const [clientId, clientSecret] = process.argv.slice(2)
if (!clientId || !clientSecret) {
  console.error('用法: node scripts/get-token.mjs <client_id> <client_secret>')
  process.exit(1)
}

const out = path.join(root, 'token.json')
if (fs.existsSync(out)) {
  console.error(`${out} 已存在，先删掉或改名再重跑`)
  process.exit(1)
}

const authorize =
  `${AUTH_URL}?client_id=${encodeURIComponent(clientId)}` +
  `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
  '&response_type=code&scope=all'

console.log('1) 在浏览器打开下面这个地址并授权：\n')
console.log(authorize + '\n')
console.log('2) 授权后浏览器会跳到一个打不开的 localhost 地址，这是正常的。')
console.log('   把地址栏里 ?code= 后面那一段复制下来。\n')

const rl = readline.createInterface({ input, output })
const code = (await rl.question('粘贴 code: ')).trim()
rl.close()

if (!code) {
  console.error('没有 code，退出')
  process.exit(1)
}

// Cloudflare in front of api.mendeley.com answers error 1010 to anything that
// does not look like a browser, /oauth/token included.
let res
try {
  res = await fetch(TOKEN_URL, {
    // A silent Cloudflare/API hang would leave the interactive prompt waiting
    // forever; Node 20 (CI's version) provides AbortSignal.timeout natively.
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization:
        'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
      'User-Agent': UA,
      Accept: '*/*'
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT
    }).toString()
  })
} catch (e) {
  console.error('换 token 失败：网络请求异常', String(e))
  process.exit(1)
}

let text
try {
  text = await res.text()
} catch (e) {
  console.error('换 token 失败：读取响应失败', String(e))
  process.exit(1)
}
if (text.length > MAX_TOKEN_BODY) {
  console.error('换 token 失败：响应体超过 1 MiB，拒绝解析')
  process.exit(1)
}
if (!res.ok) {
  console.error('换 token 失败:', res.status, text.slice(0, 400))
  process.exit(1)
}

let tok
try {
  tok = JSON.parse(text)
} catch (e) {
  console.error('换 token 失败：响应不是 JSON', String(e), text.slice(0, 200))
  process.exit(1)
}
// JSON.parse of "null" or "42" is a legal 200 body; assigning client_id to it
// used to escape as a raw TypeError with no hint about the answer.
if (!tok || typeof tok !== 'object' || Array.isArray(tok)) {
  console.error('换 token 失败：响应不是对象')
  process.exit(1)
}
tok.client_id = clientId
tok.client_secret = clientSecret
// The existsSync pre-check above is a friendly early refusal, but the prompt
// and the network round trip sit between it and this write. Two instances can
// both pass that check; 'wx' makes the second one fail instead of silently
// overwriting a token the other one is already using.
try {
  fs.writeFileSync(out, JSON.stringify(tok, null, 2), { encoding: 'utf-8', flag: 'wx' })
} catch (e) {
  console.error(`${out} 写入失败：${String(e)}；先删掉或改名再重跑`)
  process.exit(1)
}
console.log(`\n已写入 ${out}`)
console.log('token.json 已在 .gitignore 里，不会被提交。')
console.log('启动应用后点工具栏「导入 token」选中它即可。')
