'use strict'
const el = id => document.getElementById(id)
const routes = document.body.dataset
const params = new URLSearchParams(location.search)
const localNode = routes.nodeApi && params.get('node') === '1'
const fromDesk = params.get('from') === 'desk'
const endpoint = localNode ? routes.nodeApi : routes.api

// This standalone page has no React or workspace runtime. It shares only the
// local preference with the desk. Bind authored labels, never device names,
// codes, URLs, input values or the body of a server response.
const languageKey = 'life-agent.language.v1'
let english = stored(languageKey) === 'en'
const ui = (zh, en) => english ? en : zh
const labels = new Map()
function bindText(node, zh, en) {
  const render = () => { node.data = ui(zh, en) }
  labels.set(node, render)
  render()
}
function caption(zh, en) {
  const text = document.createTextNode('')
  bindText(text, zh, en)
  return text
}
for (const node of document.querySelectorAll('[data-en]')) {
  const text = Array.from(node.childNodes).find(n => n.nodeType === Node.TEXT_NODE && n.data.trim())
  if (text) bindText(text, text.data, node.dataset.en)
}
const attributes = []
for (const attr of ['aria-label', 'title', 'alt', 'placeholder']) {
  for (const node of document.querySelectorAll('[data-en-' + attr + ']')) {
    const zh = node.getAttribute(attr)
    attributes.push(() => node.setAttribute(attr, ui(zh, node.getAttribute('data-en-' + attr))))
  }
}

let lastView
function setLanguage(useEnglish, save = false) {
  english = useEnglish
  const language = ui('zh-CN', 'en')
  document.documentElement.lang = language
  const button = el('language')
  button.textContent = ui('EN', '中')
  button.lang = ui('en', 'zh-CN')
  button.title = ui('Switch to English', '切换到中文')
  button.setAttribute('aria-label', button.title)
  for (const [node, render] of labels) {
    if (node.isConnected) render()
    else labels.delete(node)
  }
  for (const render of attributes) render()
  el('localeNotice').hidden = true
  if (save) {
    try { localStorage.setItem(languageKey, language) }
    catch { el('localeNotice').hidden = false }
  }
  if (lastView && !el('content').hidden) {
    paint(lastView)
    el('addressLabel').textContent = relay ? ui('中继地址', 'Relay address') : ui('Hub 地址', 'Hub address')
    el('legacyQr').textContent = showLegacy ? ui('多线路二维码', 'Multi-network QR code') : ui('旧版二维码', 'Legacy QR code')
  }
}
el('language').onclick = () => setLanguage(!english, true)
el('saveLanguage').onclick = () => setLanguage(english, true)
window.addEventListener('storage', event => {
  if (event.key === languageKey || event.key === null) setLanguage(stored(languageKey) === 'en')
})
setLanguage(english)

function make(tag, text, cls = '') {
  const item = document.createElement(tag)
  item.className = cls
  if (text instanceof Text) item.append(text)
  else item.textContent = text
  return item
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  svg.classList.add('icon')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 24 24')
  return svg
}
function button(text, fn, cls) {
  const item = make('button', text, cls)
  item.type = 'button'
  item.onclick = fn
  return item
}
function stored(key) {
  try { return localStorage.getItem(key) || '' } catch { return '' }
}
const dark = matchMedia('(prefers-color-scheme: dark)')
function appearance() {
  let choice
  try { choice = JSON.parse(stored('life-agent.appearance.v1')) } catch { /* optional */ }
  const night = choice?.mode === 'dark' || (choice?.mode !== 'light' && dark.matches)
  const root = document.documentElement
  root.toggleAttribute('data-dark', night)
  const palette = { pine: ['#146751','#79d9b1'], bay: ['#165e9d','#86c6ff'], iris: ['#6843a3','#c7adff'], berry: ['#a13258','#ff9fbc'] }
  const accent = palette[choice?.color]
  if (Array.isArray(accent)) root.style.setProperty('--accent', accent[Number(night)])
  else root.style.removeProperty('--accent')
}
appearance()
dark.addEventListener('change', appearance)
window.addEventListener('storage', appearance)

function primaryClick(e) {
  return !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button)
}
for (const id of ['host-tab', 'node-tab']) {
  const link = el(id)
  const url = new URL(link.href)
  if (fromDesk) url.searchParams.set('from', 'desk')
  link.href = url.href
  link.onclick = e => {
    if (!primaryClick(e)) return
    if (link.hasAttribute('aria-current')) {
      e.preventDefault()
      window.scrollTo(0, 0)
    } else if (fromDesk) {
      // Keep the isolated, opener-free tab closable across role switches.
      e.preventDefault()
      location.replace(link.href)
    }
  }
}
if (fromDesk && el('back')) {
  el('back').onclick = e => {
    if (!primaryClick(e)) return
    e.preventDefault()
    window.close()
    setTimeout(() => location.replace(el('back').href), 250)
  }
}

function notice(text, error = false) {
  const box = el('notice')
  box.toggleAttribute('data-error', error)
  box.textContent = text
  if (text && (box.getBoundingClientRect().top < 66 || box.getBoundingClientRect().bottom > innerHeight)) {
    box.scrollIntoView({block:'nearest'})
  }
}

let expires = 0, boundHost = '', invitation = ''
let currentQR = '', legacyQR = '', showLegacy = false, autoChanged = false
const names = {lan:'局域网', tailscale:'Tailscale', relay:'公网中继'}
const states = {online:'可用', offline:'不可达', checking:'检测中', unconfigured:'未配置', idle:'未启用', revoked:'授权失效'}
function statusLabel(status) {
  if (!english) return status
  const captions = {
    局域网:'LAN', 公网中继:'Public relay', 可用:'Available', 不可达:'Unreachable', 检测中:'Checking',
    未配置:'Not configured', 未启用:'Off', 授权失效:'Authorization expired', 未连接:'Disconnected',
    已连接:'Connected', '连接中，离线时自动重试':'Connecting, retries automatically when offline',
    未启用中继:'Relay off', 中继在线:'Relay online', 中继连接中:'Connecting to relay',
    中继连接异常:'Relay unavailable',
  }
  return Object.prototype.hasOwnProperty.call(captions, status) ? captions[status] : status
}
let lastChecks = '', requestedAt = 0
function connectionStatus(v, hub) {
  const checks = v.Checks || []
  const local = !hub && v.Active === 'local'
  const ready = checks.some(c => c.State !== 'idle' && c.State !== 'unconfigured')
  const at = Math.max(0, ...checks.map(c => c.CheckedAt || 0))
  if (at > requestedAt || Date.now() / 1000 - requestedAt > 12) requestedAt = 0
  el('checked').textContent = at ? ui('上次检测 ', 'Last checked ') + new Date(at * 1000).toLocaleTimeString(document.documentElement.lang, {hour12:false}) : ''
  el('probe').disabled = !ready || !!requestedAt
  el('probe').textContent = requestedAt ? ui('检测中…', 'Checking…') : ui('立即检测', 'Check now')
  el('pathTitle').textContent = hub ? ui('本机接入状态', 'Local connectivity') : ui('到 Hub 的连接状态', 'Connection to Hub')
  const key = JSON.stringify([checks, local, english])
  if (key !== lastChecks) {
    lastChecks = key
    el('checks').replaceChildren(...Object.entries(names).map(([kind, name]) => {
      const item = make('div', '')
      const c = checks.find(c => c.Kind === kind)
      const good = c?.State === 'online'
      const bad = c?.State === 'offline' || c?.State === 'revoked'
      const state = c?.Active && good ? ui('使用中', 'In use') : statusLabel(states[c?.State]) || (local ? ui('无需连接', 'No connection needed') : statusLabel('未配置'))
      item.append(make('dt', statusLabel(name)), make('dd', state + (c?.LatencyMS ? ' · ' + c.LatencyMS + ' ms' : ''),
        good ? 'online' : bad ? 'warn' : 'away'))
      return item
    }))
  }
  const warning = checks.find(c => c.Note)?.Note
  const hint = hub ? ui('这里显示本机自测结果。已配对设备优先使用局域网，其次是 Tailscale 和公网中继。', 'Local connectivity checks. Paired devices try LAN first, followed by Tailscale and the public relay.')
    : local ? ui('正在使用本机 Hub，无需网络。切换到其他已配对的 Hub 后会自动检测三条线路。', 'The local Hub needs no network. When you switch to another paired Hub, all three routes are checked automatically.')
    : v.Active === 'legacy' ? ui('当前使用原配置地址。通过配对码添加 Hub 后可自动切换线路。', 'Using the original configured address. Add a Hub with a pairing code for automatic route selection.')
    : !checks.length ? ui('连接已配对的 Hub 后，会自动检测三条线路。', 'All three routes are checked automatically after you connect to a paired Hub.')
    : ui('优先使用局域网，其次是 Tailscale 和公网中继。连接正常时保留当前工作。', 'LAN is preferred, followed by Tailscale and the public relay. Work continues on the current connection while it is healthy.')
  el('pathHint').textContent = checks.some(c => c.State === 'revoked') ? ui('授权已失效，请重新配对。', 'Authorization expired. Pair again.')
    : warning || (checks.some(c => c.State === 'offline') ? ui('请检查两端网络、Tailscale 登录和中继连接。后台会自动重试。', 'Check both networks, Tailscale sign-in and the relay. Retries run in the background.') : hint)
  const canChoose = hub && v.Network?.Interfaces?.length && v.Peers?.length && !v.Network.Code
  el('enablePaths').hidden = !canChoose || v.Auto
  el('singlePath').hidden = !canChoose || !v.Auto
  el('showRelay').hidden = !hub || !!v.Address
  el('pathActions').hidden = el('enablePaths').hidden && el('showRelay').hidden
}
function drawQR() {
  if (currentQR) el('qr').src = 'data:image/png;base64,' + (showLegacy ? legacyQR : currentQR)
  else el('qr').removeAttribute('src')
  el('legacyQr').hidden = !legacyQR
  el('legacyQr').textContent = showLegacy ? ui('多线路二维码', 'Multi-network QR code') : ui('旧版二维码', 'Legacy QR code')
}
el('legacyQr').onclick = () => { showLegacy = !showLegacy; drawQR() }
el('auto').onchange = () => { autoChanged = true }
el('probe').onclick = () => update({Op:'check'})
el('showRelay').onclick = () => {
  el('advanced').open = el('options').open = true
  el('server').focus()
}
el('enablePaths').onclick = () => update({Op:'paths', Address:el('network').value})
el('singlePath').onclick = () => confirm(ui('停止其他直连，正在使用这些线路的设备会断开。继续吗？', 'Stop other direct connections? Devices using them will disconnect.')) &&
  update({Op:'paths', Address:el('network').value, Single:true})
function network(n) {
  el('networkPanel').hidden = el('netopts').hidden = !n
  if (!n) return
  const choices = n.Interfaces || []
  const select = el('network')
  const key = JSON.stringify([choices, n.Tailscale, english])
  const label = ip => (ip === n.Tailscale ? 'Tailscale' : ip.startsWith('100.') ? ui('共享地址，请核对 Tailscale', 'Shared address, check Tailscale') : ui('局域网', 'LAN')) + ' · ' + ip
  if (key !== select.dataset.list) {
    const selected = select.value || n.Host
    select.replaceChildren(...choices.map(ip => new Option(label(ip), ip)))
    select.dataset.list = key
    if (choices.includes(selected)) select.value = selected
  }
  boundHost = n.Host
  el('networkHint').textContent = choices.length > 1 ? choices.length + ui(' 个可用网络', ' networks available') : choices.length ? label(choices[0]) : ui('未连接', 'Disconnected')
  el('problem').textContent = n.Problem || (!choices.length ? ui('生成 12 位码需连接局域网或 Tailscale。跨网也可在「其他连接方式」使用中继地址和 9 位码。', 'Connect to LAN or Tailscale for a 12-character code. For other networks, use a relay address and 9-digit code under Other ways to connect.') : '')
  el('generate').disabled = el('refreshCode').disabled = !choices.length
  el('before').hidden = !!n.Code
  el('invite').hidden = !n.Code
  if (n.Code !== invitation) {
    if (invitation && !n.Code && expires <= Date.now()) notice(ui('配对码已过期，可以重新生成。', 'The pairing code expired. Generate a new one.'))
    invitation = n.Code
    showLegacy = false
    el('phrase').textContent = n.Code.match(/.{1,4}/g)?.join(' ') || ''
  }
  if (currentQR !== n.QR || legacyQR !== n.LegacyQR) {
    currentQR = n.QR
    legacyQR = n.LegacyQR
    if (!legacyQR) showLegacy = false
    drawQR()
  }
  expires = Date.parse(n.Until)
  countdown()
}
function countdown() {
  if (!invitation) return
  const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000))
  el('qr').hidden = el('phrase').parentElement.hidden = !seconds
  const minutes = Math.floor(seconds / 60)
  const rest = String(seconds % 60).padStart(2, '0')
  el('expires').textContent = seconds
    ? ui(`仅限一台设备 · ${minutes} 分 ${rest} 秒后失效`, `One device · Expires in ${minutes}:${rest}`)
    : ui('配对码已失效，请重新生成', 'Pairing code expired. Generate a new one.')
}
setInterval(countdown, 1000)
el('generate').onclick = el('refreshCode').onclick = () => {
  const Address = el('network').value
  if (boundHost && boundHost !== Address && !confirm(ui('更换网络会断开已连接的设备，继续吗？', 'Changing networks disconnects existing devices. Continue?'))) return
  update({ Op:'invite', Address, Single:!el('auto').checked })
}
el('cancelCode').onclick = () => update({ Op:'cancel-invite' })
el('copyCode').onclick = async () => {
  try {
    await navigator.clipboard.writeText(invitation)
    notice(ui('配对码已复制，只分享给你要连接的设备。', 'Pairing code copied. Share it only with the device you want to connect.'))
  } catch {
    const range = document.createRange()
    range.selectNodeContents(el('phrase'))
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    notice(ui('请手动复制选中的配对码。', 'Copy the selected pairing code manually.'))
  }
}
el('nearby').onsubmit = e => {
  e.preventDefault()
  update({ Op:'pair', Code:el('digits').value })
}
let relay
const addresses = { relay:stored('relay'), direct:stored('direct') }
function mode(value) {
  if (relay !== undefined) addresses[relay ? 'relay' : 'direct'] = el('address').value
  relay = value
  el('direct').setAttribute('aria-pressed', !relay)
  el('relay').setAttribute('aria-pressed', relay)
  el('addressLabel').textContent = relay ? ui('中继地址', 'Relay address') : ui('Hub 地址', 'Hub address')
  el('address').placeholder = relay ? 'https://relay.example.org' : 'https://home.example.ts.net'
  el('address').value = addresses[relay ? 'relay' : 'direct']
}
el('direct').onclick = () => mode(false)
el('relay').onclick = () => mode(true)
el('rotate').onclick = () => confirm(ui('更换后旧码和未确认的请求失效，已配对设备保留。', 'Replacing the code invalidates the old code and pending requests. Paired devices are kept.')) && update({ Op:'rotate' })
el('disable').onclick = () => confirm(ui('断开所有中继连接并清除中继配置？', 'Disconnect all relay connections and clear the relay settings?')) && update({ Op:'relay' })
el('setup').onsubmit = e => {
  e.preventDefault()
  if (!el('disable').hidden && !confirm(ui('保存会重连中继，请确认当前没有任务执行。', 'Saving reconnects the relay. Make sure no tasks are running before continuing.'))) return
  update({ Op:'relay', Address:el('server').value, Secret:el('secret').value, EnablePaths:!el('relayPrivate').hidden && el('alsoPrivate').checked })
}
el('pair').onsubmit = e => {
  e.preventDefault()
  update({ Op:'pair', Address:el('address').value, Relay:relay, Code:el('legacydigits').value })
}

function requestForm(q, hub) {
  const section = make('section', '')
  section.dataset.request = q.Key
  const form = make('form', '')
  section.append(make('h2', caption(`与 ${q.Name} 配对`, `Pair with ${q.Name}`)))
  const manage = make('input', '')
  manage.type = 'checkbox'
  if (q.Mobile) {
    section.append(make('p', caption('只确认你手中的手机。配对后，它可以查看消息和会话、派发任务并审批。', 'Confirm only the phone in your hand. Once paired, it can view messages and sessions, assign tasks and approve actions.')))
    const grant = make('label', '', 'grant')
    grant.append(manage, caption('额外允许管理工作台设置、消息渠道、文件发送和交付配置', 'Also allow management of workspace settings, channels, file sending and delivery configuration'))
    form.append(grant)
  } else {
    section.append(make('small', caption('请在对方电脑上输入这 6 位数字。只允许你发起的配对。', 'Enter these 6 digits on the other computer. Only allow pairings you started.')), make('strong', q.Verify))
  }
  const label = make('label', q.Mobile ? caption('输入手机显示的 8 位确认数字', 'Enter the 8 digits on your phone') : caption('输入对方电脑显示的 6 位数字', 'Enter the 6 digits on the other computer'))
  const input = make('input', '')
  input.required = true
  input.inputMode = 'numeric'
  input.pattern = q.Mobile ? '[0-9]{8}' : '[0-9]{6}'
  input.oninput = () => { input.value = input.value.replace(/\s+/g, '') }
  input.autocomplete = 'off'
  label.append(input)
  const actions = make('div', '', 'actions')
  actions.append(make('button', hub ? caption('允许配对', 'Allow pairing') : caption('确认并保存', 'Confirm and save'), 'go'),
    button(caption('取消', 'Cancel'), () => update({ Op:'deny', ID:q.Key })))
  form.append(label, actions)
  form.onsubmit = e => {
    e.preventDefault()
    update({ Op:hub ? 'approve' : 'confirm', ID:q.Key, Code:input.value, Manage:manage.checked })
  }
  section.append(form)
  if (!hub) section.append(make('small', caption('请先在对方电脑点「允许配对」，再回这里确认并保存。', 'Select Allow pairing on the other computer first, then return here to confirm and save.')))
  return section
}

// A phone going online must not reset a confirmation that's being typed.
const pending = new Map()
function requests(items, hub) {
  for (const [key, section] of pending) {
    if (!items.some(q => q.Key === key)) {
      for (const node of labels.keys()) if (section.contains(node)) labels.delete(node)
      section.remove()
      pending.delete(key)
    }
  }
  for (const q of items) {
    if (pending.has(q.Key)) continue
    const section = requestForm(q, hub)
    pending.set(q.Key, section)
    el('requests').append(section)
    // When scanning on a short screen, scroll anchoring can leave the
    // confirmation above the code. Never move someone typing another one.
    if (hub && (document.activeElement === document.body || el('networkPanel').contains(document.activeElement))) {
      section.scrollIntoView({block:'nearest'})
    }
  }
}
function peerRow(p, v, hub) {
  const row = make('div', '', 'line row')
  const left = make('div', '', 'peer')
  const details = make('div', '')
  const active = v.Active === p.ID
  const saved = p.ID !== 'legacy' && p.ID !== 'local'
  const identity = (hub ? (p.Mobile ? ui('配对', 'Pairing') : 'Node') : 'Hub') + ui(' 标识 ', ' ID ') + p.ID.slice(0, 10)
  const target = saved ? p.Name + ui('（', ' (') + identity + ui('）', ')') : p.Name
  details.append(make('b', p.Name))
  const meta = make('div', '', 'meta')
  if (hub) meta.append(make('span', p.Online ? ui('在线', 'Online') : ui('离线', 'Offline'), p.Online ? 'online' : 'away'))
  if (saved) {
    if (!hub && p.Address) meta.append(make('span', p.Address))
    const kind = p.Mobile ? p.Platform || ui('手机', 'Phone') : hub ? ui('电脑', 'Computer') : ui('电脑 Hub', 'Computer Hub')
    if (hub && p.Online && names[p.Path]) meta.append(make('span', statusLabel(names[p.Path])))
    meta.append(make('span', kind + ' · ' + identity))
  } else if (p.ID === 'local') meta.append(make('span', ui('由这台电脑管理任务和会话', 'This computer manages tasks and sessions')))
  details.append(meta)
  left.append(icon(p.Mobile ? 'mobile' : 'laptop'), details)
  const actions = make('div', '', 'actions')
  if (hub && p.Mobile) {
    const label = p.Manage ? ui('关闭管理权限', 'Remove management access') : ui('允许管理', 'Allow management')
    actions.append(button(label, () => confirm(ui(`为 ${target} ${label}？管理权限包括工作台设置、消息渠道、文件发送和交付配置。`,
      `${label} for ${target}? This includes workspace settings, channels, sending files and delivery configuration.`)) &&
      update({ Op:'manage', ID:p.ID, Manage:!p.Manage })))
  }
  if (hub) {
    actions.append(button(ui('撤销授权', 'Revoke access'), () => confirm(ui(`撤销 ${target} 的授权并断开连接？再次接入需要重新配对。`,
      `Revoke access and disconnect ${target}? Connecting again requires pairing.`)) &&
      update({ Op:'revoke', ID:p.ID }), 'warn'))
  } else if (active) {
    actions.append(make('span', ui('当前 Hub', 'Current Hub'), 'status'))
    if (!v.Embedded) actions.append(button(ui('断开', 'Disconnect'), () => update({ Op:'switch', ID:'off' })))
  } else {
    actions.append(button(ui('连接', 'Connect'), () => confirm(ui(`连接 ${target} 并分享此节点配置的工作区和会话？原 Hub 将断开。`,
      `Connect to ${target} and share this node’s configured workspaces and sessions? The current Hub will disconnect.`)) &&
      update({ Op:'switch', ID:p.ID }), 'go'))
    if (saved) actions.append(button(ui('移除', 'Remove'), () => confirm(ui(`从本机移除 ${target}？`, `Remove ${target} from this computer?`)) && update({ Op:'forget', ID:p.ID }), 'warn'))
  }
  row.append(left, actions)
  return row
}

let previous = '', initialized = false
function paint(v) {
  lastView = v
  const hub = v.Role === 'hub'
  el('loading').hidden = true
  el('content').hidden = el('computer').hidden = false
  el('tabs').hidden = !v.Embedded
  el(hub ? 'host-tab' : 'node-tab').setAttribute('aria-current', 'page')
  el('title').textContent = v.Embedded || hub ? ui('设备配对', 'Pair devices') : ui('这台电脑的 Node', 'Node on this computer')
  document.title = (hub ? ui('设备配对', 'Pair devices') : ui('切换 Hub', 'Switch Hub')) + ui(' · 小刺', ' · Moki')
  el('name').textContent = v.Name
  el('identity').textContent = (hub ? 'Hub' : 'Node') + ui(' 标识 ', ' ID ') + v.ShortID
  el('status').textContent = hub ? ui('本机 Hub', 'Local Hub') : statusLabel(v.Status)
  el('status').toggleAttribute('data-online', !hub && v.Status === '已连接')
  el('node').hidden = el('nodeOptions').hidden = hub
  el('hub').hidden = !hub
  connectionStatus(v, hub)
  if (hub && !autoChanged) el('auto').checked = v.Auto || !v.Network?.Host
  network(v.Network)
  if (hub) {
    const status = el('relay-status')
    if (status.textContent !== statusLabel(v.Status)) status.textContent = statusLabel(v.Status)
    const online = v.Status === '中继在线'
    const error = v.Address && !online && v.Status !== '中继连接中'
    status.className = online ? 'status' : error ? 'warn' : ''
    el('relayHint').textContent = v.Address ? (error ? ui('中继连接异常', 'Relay unavailable') : statusLabel(v.Status)) : ui('Tailscale 与自建中继', 'Tailscale and self-hosted relay')
    el('relayHint').classList.toggle('warn', !!error)
    el('code').textContent = v.Code.replace(/(\d{3})(?=\d)/g, '$1 ')
    el('codeHint').textContent = !v.Address
      ? ui('手机用这 9 位数字配对，需先在下方配置公网中继。已有局域网或 Tailscale 时，可直接扫码或输入 12 位码。', 'To use these 9 digits on a phone, configure a public relay below. On LAN or Tailscale, scan or enter the 12-character code instead.')
      : online ? ui('手机 App 或另一台电脑可输入这 9 位数字和下方中继地址。', 'On your phone or another computer, enter these 9 digits and the relay address below.')
      : ui('请等中继在线后再用这 9 位数字。已有局域网或 Tailscale 时，可直接扫码或输入 12 位码。', 'Wait for the relay to come online before using these 9 digits. On LAN or Tailscale, scan or enter the 12-character code.')
    el('current').textContent = v.Address || ui('跨网时可配置自建中继，电脑和手机使用同一地址。', 'For different networks, set up a relay and use the same address on the computer and phone.')
    el('disable').hidden = !v.Address
    el('relayPrivate').hidden = !v.Network || v.Auto || !!v.Network.Host
  }
  if (!initialized) {
    el('server').value = v.Address
    if (!hub) mode(stored('last') === 'relay')
    initialized = true
  }
  requests(v.Requests || [], hub)
  const peers = (v.Peers || []).sort((a, b) => a.ID.localeCompare(b.ID))
  const key = JSON.stringify([peers, v.Active, english])
  if (key === previous) return
  previous = key
  el('heading').textContent = hub ? ui('已配对设备', 'Paired devices') : ui('我的 Hub', 'My Hubs')
  const connected = peers.filter(p => p.Online).length
  el('count').textContent = hub && peers.length
    ? ui(`${connected} 台在线 · 共 ${peers.length} 台`, `${connected} of ${peers.length} online`) : ''
  const list = el('list')
  const focus = document.activeElement
  const focusedPeer = focus.closest('#list .line')?.dataset.id
  list.replaceChildren()
  if (!peers.length) {
    const empty = make('div', '', 'empty')
    empty.append(icon('devices'), make('span', hub ? ui('还没有配对的设备。完成配对后，可以在这里管理权限。', 'No devices paired yet. Manage permissions here after pairing.') : ui('还没有保存的 Hub。请在下方发起配对。', 'No Hubs saved yet. Start pairing below.')))
    list.append(empty)
  }
  for (const p of peers) {
    const row = peerRow(p, v, hub)
    row.dataset.id = p.ID
    list.append(row)
    if (focusedPeer === p.ID) {
      Array.from(row.querySelectorAll('button')).find(b => b.textContent === focus.textContent)?.focus({preventScroll:true})
    }
  }
}

async function readPanel(action) {
  const r = await fetch(endpoint, {
    method:action ? 'POST' : 'GET',
    headers:{'X-Lifeagent-Admin':'1', 'Content-Type':'application/json'},
    body:JSON.stringify(action),
    cache:'no-store',
  })
  if (r.status === 404 || (r.ok && !r.headers.get('content-type')?.includes('json'))) {
    throw Error(ui('本机未启用 Node。请返回工作台，在运行服务的电脑上检查设置。', 'Node is off on this computer. Return to the workspace and check settings on the host computer.'))
  }
  if (!r.ok) throw Error((await r.text()).trim())
  return r.json()
}

function completed(a, v, reminder) {
  if (a.Op === 'pair') {
    if (a.Address) {
      try {
        const kind = a.Relay ? 'relay' : 'direct'
        localStorage.setItem(kind, a.Address)
        localStorage.setItem('last', kind)
      } catch { /* A storage failure does not undo a submitted request. */ }
      el('legacydigits').value = ''
    }
    el('digits').value = ''
  }
  if (a.Op === 'relay') {
    el('secret').value = ''
    el('options').open = false
    el('server').value = v.Address
  }
  notice({
    approve:reminder ? ui(`已允许，请在对方电脑输入 ${reminder} 确认保存。`, `Approved. Enter ${reminder} on the other computer to confirm and save.`) : ui('配对成功，请在手机上继续。', 'Paired. Continue on your phone.'),
    paths:v.Auto ? ui('已启用局域网和 Tailscale，后台会自动检测。', 'LAN and Tailscale enabled. Checks run in the background.') : ui('已保留所选直连。', 'Kept the selected direct connection.'),
    confirm:ui('已保存。请在「我的 Hub」中选择要连接的电脑。', 'Saved. Choose a computer in My Hubs to connect.'),
    pair:ui('请求已发出，请在两台电脑上核对数字。', 'Request sent. Verify the digits on both computers.'),
    deny:ui('已取消这次配对。', 'Pairing canceled.'), revoke:ui('已撤销设备授权。', 'Device access revoked.'), forget:ui('已移除这个 Hub。', 'Hub removed.'),
    manage:a.Manage ? ui('已允许这台手机管理工作台。', 'This phone can now manage the workspace.') : ui('已关闭这台手机的管理权限。', 'Management access removed for this phone.'),
  }[a.Op] || '')
  if (a.Op === 'pair') el('requests').querySelector('input[inputmode]')?.focus()
  if (a.Op === 'invite') el('copyCode').focus({preventScroll:true})
  if (a.Op === 'cancel-invite') el('generate').focus({preventScroll:true})
}

let busy = false, reading = false, version = 0
async function update(a) {
  if (busy || (reading && !a)) return
  const seq = ++version
  reading = true
  const reminder = a?.Op === 'approve' && pending.get(a.ID)?.querySelector('strong')?.textContent
  if (a) {
    busy = true
    el('content').setAttribute('aria-busy', 'true')
    el('notice').textContent = ui('正在处理…', 'Working…')
  }
  try {
    const v = await readPanel(a)
    if (seq !== version) return
    if (a?.Op === 'check') requestedAt = Math.floor(Date.now() / 1000)
    if (a?.Op === 'paths' || a?.Op === 'invite') autoChanged = false
    paint(v)
    el('offline').hidden = true
    if (a) completed(a, v, reminder)
  } catch (e) {
    // A rejected code consumes the request. A failed connection can be retried.
    if (a?.Op === 'approve' || a?.Op === 'confirm') {
      const fresh = await readPanel().catch(() => null)
      if (fresh && seq === version) paint(fresh)
    }
    if (seq !== version) return
    const reason = e instanceof TypeError ? ui('无法连接本机服务。请确认工作台正在运行。', 'Local service unavailable. Check that the workspace is running.') : e.message
    if (a) notice(reason, true)
    else {
      el('loading').hidden = true
      el('offline').hidden = false
      el('offline').firstElementChild.textContent = reason
      el('status').textContent = ui('本机服务离线', 'Local service offline')
      el('status').removeAttribute('data-online')
      el('relay-status').textContent = ''
      el('content').hidden = true
    }
  } finally {
    if (seq === version) {
      reading = busy = false
      el('content').removeAttribute('aria-busy')
    }
  }
}
el('retry').onclick = () => update()
update()
setInterval(() => update(), 2000)
