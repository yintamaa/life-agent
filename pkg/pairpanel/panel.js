'use strict'
const el = id => document.getElementById(id)
const routes = document.body.dataset
const params = new URLSearchParams(location.search)
const localNode = routes.nodeApi && params.get('node') === '1'
const fromDesk = params.get('from') === 'desk'
const endpoint = localNode ? routes.nodeApi : routes.api

function make(tag, text, cls = '') {
  const item = document.createElement(tag)
  item.className = cls
  item.textContent = text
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
let lastChecks = '', requestedAt = 0
function connectionStatus(v, hub) {
  const checks = v.Checks || []
  const local = !hub && v.Active === 'local'
  const ready = checks.some(c => c.State !== 'idle' && c.State !== 'unconfigured')
  const at = Math.max(0, ...checks.map(c => c.CheckedAt || 0))
  if (at > requestedAt || Date.now() / 1000 - requestedAt > 12) requestedAt = 0
  el('checked').textContent = at ? '上次检测 ' + new Date(at * 1000).toLocaleTimeString('zh-CN', {hour12:false}) : ''
  el('probe').disabled = !ready || !!requestedAt
  el('probe').textContent = requestedAt ? '检测中…' : '立即检测'
  el('pathTitle').textContent = hub ? '本机接入状态' : '到 Hub 的连接状态'
  const key = JSON.stringify([checks, local])
  if (key !== lastChecks) {
    lastChecks = key
    el('checks').replaceChildren(...Object.entries(names).map(([kind, name]) => {
      const item = make('div', '')
      const c = checks.find(c => c.Kind === kind)
      const good = c?.State === 'online'
      const bad = c?.State === 'offline' || c?.State === 'revoked'
      const state = c?.Active && good ? '使用中' : states[c?.State] || (local ? '无需连接' : '未配置')
      item.append(make('dt', name), make('dd', state + (c?.LatencyMS ? ' · ' + c.LatencyMS + ' ms' : ''),
        good ? 'online' : bad ? 'warn' : 'away'))
      return item
    }))
  }
  const warning = checks.find(c => c.Note)?.Note
  const hint = hub ? '这里显示电脑自测结果。要确认离开 Wi-Fi 后能否使用，请用手机流量在「手机设置 → 连接状态」点「立即检测」。'
    : local ? '正在使用本机 Hub，无需网络。切换到其他已配对的 Hub 后会自动检测三条线路。'
    : v.Active === 'legacy' ? '当前使用原配置地址。通过配对码添加 Hub 后可自动切换线路。'
    : !checks.length ? '连接已配对的 Hub 后，会自动检测三条线路。'
    : '优先使用局域网，其次是 Tailscale 和公网中继。连接正常时保留当前工作。'
  el('pathHint').textContent = checks.some(c => c.State === 'revoked') ? '授权已失效，请重新配对。'
    : warning || (checks.some(c => c.State === 'offline') ? '请检查两端网络、Tailscale 登录和中继连接。后台会自动重试。' : hint)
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
  el('legacyQr').textContent = showLegacy ? '多线路二维码' : '旧版二维码'
}
el('legacyQr').onclick = () => { showLegacy = !showLegacy; drawQR() }
el('auto').onchange = () => { autoChanged = true }
el('probe').onclick = () => update({Op:'check'})
// Polls may change reachability. Keep the user's network choice and any
// half-entered confirmation intact while a route is being checked.
let latest, across, share = '', ready = false, conflict = false
function chooseNetwork(value) {
  across = value
  if (latest?.Network) network(latest)
}
el('same').onclick = () => chooseNetwork(false)
el('across').onclick = () => chooseNetwork(true)
function tailAddress(v) {
  const n = v?.Network
  return n?.Tailscale && n.Interfaces?.includes(n.Tailscale) ? n.Tailscale : ''
}
el('backLocal').onclick = () => {
  const tail = tailAddress(latest)
  if (tail) el('network').value = tail
  chooseNetwork(false)
  el('generate').focus()
}
el('network').onchange = () => { if (latest?.Network) network(latest) }
el('showRelay').onclick = () => {
  chooseNetwork(true)
  el('across').focus()
}
el('configure').onclick = () => {
  el('advanced').open = el('options').open = true
  el('server').focus()
}
el('useDefault').onclick = () => {
  if (!latest?.DefaultRelay || latest.Address) return
  update({Op:'relay', Address:latest.DefaultRelay, UseDefault:true})
}
el('checkRelay').onclick = () => update({Op:'check'})
el('enablePaths').onclick = () => update({Op:'paths', Address:el('network').value})
el('singlePath').onclick = () => confirm('停止其他直连，正在使用这些线路的设备会断开。继续吗？') &&
  update({Op:'paths', Address:el('network').value, Single:true})

function choice(v, direct, online, check) {
  const enabled = !!v.Address
  const offered = !!v.DefaultRelay
  const tail = tailAddress(v)
  const offline = enabled && !online && (check?.State === 'offline' || !['中继在线','中继连接中'].includes(v.Status))
  el('same').setAttribute('aria-pressed', !across)
  el('across').setAttribute('aria-pressed', across)
  el('localIntro').hidden = across
  el('directHint').textContent = tail && el('network').value === tail
    ? '已选 Tailscale。两端接入同一 Tailscale 网络后，即使不在同一 Wi-Fi 也可扫码或输入 12 位码。'
    : '连到同一 Wi-Fi 或 Tailscale，扫码后回到这里确认。'
  el('crossIntro').hidden = !across
  el('autoLabel').hidden = !direct
  el('showRelay').hidden = across || !!v.Network.Code
  el('pathActions').hidden = el('enablePaths').hidden && el('showRelay').hidden
  el('generate').hidden = across && !online
  el('generate').disabled = across ? !online : !direct
  const title = across ? '生成跨网邀请' : '生成配对码'
  if (el('generate').lastChild.textContent !== title) el('generate').lastChild.textContent = title
  el('useDefault').hidden = !across || enabled || !offered
  el('configure').hidden = !across || enabled
  el('configure').textContent = offered ? '改用自建中继' : '使用自建中继'
  el('stopRelay').hidden = !across || !enabled
  el('backLocal').hidden = !across || !direct || (enabled || offered) && !(tail && !online)
  el('backLocal').textContent = tail ? '改用 Tailscale 直连' : '改用同一网络'
  el('backLocal').classList.toggle('go', !enabled && !offered)
  el('checkRelay').hidden = !across || !offline
  el('checkRelay').disabled = !!requestedAt
  el('checkRelay').textContent = requestedAt ? '检测中…' : '重新检测'
  if (!across) return
  const origin = v.Address || v.DefaultRelay
  el('origin').textContent = origin?.replace(/^https:\/\//, '') || ''
  const state = !enabled ? (offered ? '默认中继 · 未启用' : '此版本暂未提供默认中继')
    : (v.Managed ? '默认中继' : '自建中继') + (online ? ' · 可用' : offline ? ' · 连接异常' : ' · 连接检测中')
  if (el('crossState').textContent !== state) el('crossState').textContent = state
  el('crossState').className = online ? 'online' : offline ? 'warn' : ''
  el('crossHint').textContent = !enabled ? (offered
    ? '启用后，出门也能连这台电脑。中继转发加密数据，可看到连接时间、IP 和流量。可随时停用。'
    : '可先连到同一 Wi-Fi 或 Tailscale。已有自建中继的用户只需在电脑配置一次，手机直接扫码。')
    : online ? '手机可用流量连接。扫码或粘贴邀请后，在这台电脑确认。'
    : offline ? (check?.Note || v.Status) + '。请检查网络和服务状态，连接恢复后会自动重试。'
    : '正在检查这台电脑能否通过中继接收连接。检测通过后可以生成邀请。'
}

function network(v) {
  const n = v.Network
  el('networkPanel').hidden = el('netopts').hidden = !n
  if (!n) return
  const choices = n.Interfaces || []
  const select = el('network')
  const key = JSON.stringify([choices, n.Tailscale])
  const label = ip => (ip === n.Tailscale ? 'Tailscale' : ip.startsWith('100.') ? '共享地址，请核对 Tailscale' : '局域网') + ' · ' + ip
  if (key !== select.dataset.list) {
    const selected = select.value || n.Host
    select.replaceChildren(...choices.map(ip => new Option(label(ip), ip)))
    select.dataset.list = key
    if (choices.includes(selected)) select.value = selected
  }
  boundHost = n.Host
  el('networkHint').textContent = choices.length > 1 ? choices.length + ' 个可用网络' : choices.length ? label(choices[0]) : '未连接'
  const check = v.Checks?.find(c => c.Kind === 'relay')
  const online = !!v.Address && v.Status === '中继在线' && check?.State === 'online'
  if (n.Code) across = !!n.RelayOnly
  else if (across === undefined) across = !choices.length && !!(v.Address || v.DefaultRelay)
  choice(v, !!choices.length, online, check)
  el('problem').textContent = across ? n.InviteProblem || '' : n.Problem ||
    (!choices.length ? '未找到直连网络。请连上 Wi-Fi 或 Tailscale，或选择「跨网连接」。' : '')
  el('refreshCode').disabled = across ? !online : !choices.length
  el('networkPanel').toggleAttribute('data-cross', across)
  el('before').hidden = !!n.Code
  el('invite').hidden = !n.Code
  if (n.Code !== invitation) {
    if (invitation && !n.Code && expires <= Date.now()) notice('配对码已过期，可以重新生成。')
    showLegacy = false
    el('rawInvite').hidden = true
    el('rawInvite').value = ''
    invitation = n.Code || ''
  }
  ready = !across || (online && n.Ready && !!n.Share)
  const interrupted = across && !!n.Code && !online
  conflict = !interrupted && !!n.InviteProblem
  share = ready ? n.Share || '' : ''
  const phrase = ready ? invitation.match(across ? /.{1,3}/g : /.{1,4}/g)?.join(' ') || '' : ''
  if (el('phrase').textContent !== phrase) el('phrase').textContent = phrase
  if (!ready) {
    el('rawInvite').hidden = true
    el('rawInvite').value = ''
  }
  el('inviteTitle').textContent = !across ? '扫码或输入配对码' : ready ? '扫码或粘贴跨网邀请'
    : interrupted ? '中继暂不可用，正在重连' : conflict ? '暂时无法生成邀请' : '正在准备跨网邀请…'
  el('inviteHint').textContent = !across ? '用 Android 或 iOS App 扫码，也可在手机或另一台电脑的「切换 Hub」输入 12 位码直连。'
    : interrupted ? '先别扫码。连接恢复后会重新显示有效邀请，也可以取消后改用同一网络。'
    : !ready ? (conflict ? '可以换一个码，或取消后检查中继。' : '请保持工作台开启，等待中继就绪。')
    : '用小刺扫码或点「输入配对码或粘贴邀请」。另一台电脑在「切换 Hub」粘贴。手机需 Android 版 0.5 或 iOS 版 0.3 及以上。' +
      (v.Managed ? '两端使用相同默认中继时，只需输入下方 9 位码。' : '手输 9 位码时，还需填写 ' + v.Address + '。')
  const qr = ready ? n.QR || '' : ''
  if (currentQR !== qr || legacyQR !== n.LegacyQR) {
    currentQR = qr
    legacyQR = n.LegacyQR
    if (!legacyQR) showLegacy = false
    drawQR()
  }
  expires = Date.parse(n.Until)
  countdown()
}

function remaining(until) {
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  return seconds ? Math.floor(seconds / 60) + ' 分 ' + String(seconds % 60).padStart(2, '0') + ' 秒' : ''
}
function countdown() {
  for (const section of pending.values()) {
    const item = section.querySelector('.remaining')
    if (!item) continue
    const left = remaining(Date.parse(item.dataset.until))
    item.textContent = left ? '请在 ' + left + ' 内确认' : '请求已过期，请重新发起'
    section.querySelector('.go').disabled = !left
  }
  if (!invitation) return
  const left = remaining(expires)
  el('qr').hidden = el('phrase').parentElement.hidden = !left || !ready
  el('copyInvite').hidden = !share || !left
  if (!left) { el('rawInvite').hidden = true; el('rawInvite').value = '' }
  el('expires').textContent = left ? '仅限一台设备 · ' + left + '后失效' : '配对码已失效，请重新生成'
}
setInterval(countdown, 1000)
el('generate').onclick = el('refreshCode').onclick = () => {
  if (across) return update({ Op:'invite', Relay:true })
  const Address = el('network').value
  if (boundHost && boundHost !== Address && !confirm('更换网络会断开已连接的设备，继续吗？')) return
  update({ Op:'invite', Address, Single:!el('auto').checked })
}
el('cancelCode').onclick = () => update({ Op:'cancel-invite' })
el('copyInvite').onclick = async () => {
  if (!share || expires <= Date.now()) return
  const raw = share
  try {
    await navigator.clipboard.writeText(raw)
    if (share === raw) notice('邀请已复制。请只粘贴到自己的设备，回到这里核对数字。')
  } catch {
    if (share !== raw || expires <= Date.now()) return
    const field = el('rawInvite')
    field.value = raw
    field.hidden = false
    field.focus()
    field.select()
    notice('浏览器没有允许复制。请手动复制选中的完整邀请。')
  }
}
el('copyCode').onclick = async () => {
  if (!invitation || !ready || expires <= Date.now()) return
  try {
    await navigator.clipboard.writeText(invitation)
    notice(across ? '已复制 9 位码。需要连同地址一起复制时，请点「复制邀请」。' : '配对码已复制，只分享给你要连接的设备。')
  } catch {
    const range = document.createRange()
    range.selectNodeContents(el('phrase'))
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    notice('请手动复制选中的配对码。')
  }
}
function nodeHint() {
  const value = el('digits').value.trim()
  const short = /^\d{9}$/.test(value.replace(/[- ]/g, ''))
  el('nodeHint').textContent = short ? (latest?.DefaultRelay ? '默认中继 · ' + latest.DefaultRelay : '请粘贴完整跨网邀请，或展开下方选项填写中继地址。') :
    value.startsWith('life-agent:pair:3:') ? '跨网邀请包含中继地址。请只使用自己的电脑生成的邀请。' : ''
}
el('digits').oninput = nodeHint
el('nearby').onsubmit = e => {
  e.preventDefault()
  const code = el('digits').value.trim()
  const short = code.replace(/[- ]/g, '')
  if (/^\d{9}$/.test(short) && !latest?.DefaultRelay) {
    el('advancedNode').open = true
    mode(true)
    el('legacydigits').value = short
    el('address').focus()
    return
  }
  update({ Op:'pair', Code:code })
}
let relay
const addresses = { relay:stored('relay'), direct:stored('direct') }
function mode(value) {
  if (relay !== undefined) addresses[relay ? 'relay' : 'direct'] = el('address').value
  relay = value
  el('direct').setAttribute('aria-pressed', !relay)
  el('relay').setAttribute('aria-pressed', relay)
  el('addressLabel').textContent = relay ? '中继地址' : 'Hub 地址'
  el('address').placeholder = relay ? 'https://relay.example.org' : 'https://home.example.ts.net'
  el('address').value = addresses[relay ? 'relay' : 'direct']
}
el('direct').onclick = () => mode(false)
el('relay').onclick = () => mode(true)
el('rotate').onclick = () => confirm('更换后旧码和未确认的请求失效，已配对设备保留。') && update({ Op:'rotate' })
el('stopRelay').onclick = el('disable').onclick = () => confirm('停用会断开所有中继连接并清除中继配置。只通过中继连接的设备将离线。仍要停用吗？') && update({ Op:'relay' })
el('setup').onsubmit = e => {
  e.preventDefault()
  if (!el('disable').hidden && !confirm('保存会重连中继，请确认当前没有任务执行。')) return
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
  section.append(make('h2', '与 ' + q.Name + ' 配对'))
  if (q.Until) {
    const time = make('small', '', 'remaining')
    time.dataset.until = q.Until
    time.setAttribute('aria-live', 'off')
    section.append(time)
  }
  const manage = make('input', '')
  manage.type = 'checkbox'
  if (q.Mobile) {
    section.append(make('p', (q.Platform ? q.Platform + ' · ' : '') + (names[q.Path] ? names[q.Path] + '。' : '') + '只确认你手中的手机。配对后，它可以查看消息和会话、派发任务并审批。'))
    const grant = make('label', '', 'grant')
    grant.append(manage, document.createTextNode('额外允许管理工作台设置、消息渠道、文件发送和交付配置'))
    form.append(grant)
  } else {
    section.append(make('small', '请在对方电脑上输入这 6 位数字。只允许你发起的配对。'), make('strong', q.Verify))
  }
  const label = make('label', q.Mobile ? '输入手机显示的 8 位确认数字' : '输入对方电脑显示的 6 位数字')
  const input = make('input', '')
  input.required = true
  input.inputMode = 'numeric'
  input.maxLength = q.Mobile ? 10 : 8
  input.pattern = q.Mobile ? '[0-9]{8}' : '[0-9]{6}'
  input.oninput = () => { input.value = input.value.replace(/\s+/g, '') }
  input.autocomplete = 'off'
  label.append(input)
  const actions = make('div', '', 'actions')
  actions.append(make('button', hub ? '允许配对' : '确认并保存', 'go'),
    button('取消', () => update({ Op:'deny', ID:q.Key })))
  form.append(label, actions)
  form.onsubmit = e => {
    e.preventDefault()
    update({ Op:hub ? 'approve' : 'confirm', ID:q.Key, Code:input.value, Manage:manage.checked })
  }
  section.append(form)
  if (!hub) section.append(make('small', '请先在对方电脑点「允许配对」，再回这里确认并保存。'))
  return section
}

// A phone going online must not reset a confirmation that's being typed.
const pending = new Map()
function requests(items, hub) {
  for (const [key, section] of pending) {
    if (!items.some(q => q.Key === key)) {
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
  const identity = (hub ? (p.Mobile ? '配对' : 'Node') : 'Hub') + ' 标识 ' + p.ID.slice(0, 10)
  const target = saved ? p.Name + '（' + identity + '）' : p.Name
  details.append(make('b', p.Name))
  const meta = make('div', '', 'meta')
  if (hub) meta.append(make('span', p.Online ? '在线' : '离线', p.Online ? 'online' : 'away'))
  if (saved) {
    if (!hub && p.Address) meta.append(make('span', p.Address))
    const kind = p.Mobile ? p.Platform || '手机' : hub ? '电脑' : '电脑 Hub'
    if (hub && p.Online && names[p.Path]) meta.append(make('span', names[p.Path]))
    meta.append(make('span', kind + ' · ' + identity))
  } else if (p.ID === 'local') meta.append(make('span', '由这台电脑管理任务和会话'))
  details.append(meta)
  left.append(icon(p.Mobile ? 'mobile' : 'laptop'), details)
  const actions = make('div', '', 'actions')
  if (hub && p.Mobile) {
    const label = p.Manage ? '关闭管理权限' : '允许管理'
    actions.append(button(label, () => confirm('为 ' + target + ' ' + label + '？管理权限包括工作台设置、消息渠道、文件发送和交付配置。') &&
      update({ Op:'manage', ID:p.ID, Manage:!p.Manage })))
  }
  if (hub) {
    actions.append(button('撤销授权', () => confirm('撤销 ' + target + ' 的授权并断开连接？再次接入需要重新配对。') &&
      update({ Op:'revoke', ID:p.ID }), 'warn'))
  } else if (active) {
    actions.append(make('span', '当前 Hub', 'status'))
    if (!v.Embedded) actions.append(button('断开', () => update({ Op:'switch', ID:'off' })))
  } else {
    actions.append(button('连接', () => confirm('连接 ' + target + ' 并分享此节点配置的工作区和会话？原 Hub 将断开。') &&
      update({ Op:'switch', ID:p.ID }), 'go'))
    if (saved) actions.append(button('移除', () => confirm('从本机移除 ' + target + '？') && update({ Op:'forget', ID:p.ID }), 'warn'))
  }
  row.append(left, actions)
  return row
}

let previous = '', initialized = false
function paint(v) {
  latest = v
  const hub = v.Role === 'hub'
  el('loading').hidden = true
  el('content').hidden = el('computer').hidden = false
  el('tabs').hidden = !v.Embedded
  el(hub ? 'host-tab' : 'node-tab').setAttribute('aria-current', 'page')
  el('title').textContent = v.Embedded || hub ? '设备配对' : '这台电脑的 Node'
  document.title = (hub ? '设备配对' : '切换 Hub') + ' · 小刺'
  el('name').textContent = v.Name
  el('identity').textContent = (hub ? 'Hub' : 'Node') + ' 标识 ' + v.ShortID
  el('status').textContent = hub ? '本机 Hub' : v.Status
  el('status').toggleAttribute('data-online', !hub && v.Status === '已连接')
  el('node').hidden = el('nodeOptions').hidden = hub
  el('hub').hidden = !hub
  connectionStatus(v, hub)
  if (hub && !autoChanged) el('auto').checked = v.Auto || !v.Network?.Host
  network(v)
  if (hub) {
    const status = el('relay-status')
    if (status.textContent !== v.Status) status.textContent = v.Status
    const online = v.Status === '中继在线'
    const error = v.Address && !online && v.Status !== '中继连接中'
    status.className = online ? 'status' : error ? 'warn' : ''
    el('relayHint').textContent = v.Address ? (error ? '中继连接异常' : v.Status) : 'Tailscale 与自建中继'
    el('relayHint').classList.toggle('warn', !!error)
    el('code').textContent = v.Code.replace(/(\d{3})(?=\d)/g, '$1 ')
    el('codeHint').textContent = !v.Address || v.Managed
      ? '此码仅用于另一台电脑通过 Tailscale Serve 连接。手机请使用上方的限时邀请。'
      : online ? '兼容已有自建中继。手机 App 或另一台电脑可输入这 9 位数字和下方中继地址。新设备建议使用上方的限时邀请。'
      : '请等中继在线后再用这 9 位数字。已有局域网或 Tailscale 时，可直接扫码或输入 12 位码。'
    el('current').textContent = v.Address || (v.DefaultRelay ? '可以在上方「跨网连接」启用默认中继。' : '已有服务时，可在此设置自建中继。')
    el('disable').hidden = !v.Address
    el('relayPrivate').hidden = !v.Network || v.Auto || !!v.Network.Host
  }
  if (!initialized) {
    el('server').value = v.Managed ? '' : v.Address
    if (!hub) mode(stored('last') === 'relay')
    initialized = true
  }
  requests(v.Requests || [], hub)
  countdown()
  const peers = (v.Peers || []).sort((a, b) => a.ID.localeCompare(b.ID))
  const key = JSON.stringify([peers, v.Active])
  if (key === previous) return
  previous = key
  el('heading').textContent = hub ? '已配对设备' : '我的 Hub'
  el('count').textContent = hub && peers.length ? peers.filter(p => p.Online).length + ' 台在线 · 共 ' + peers.length + ' 台' : ''
  const list = el('list')
  const focus = document.activeElement
  const focusedPeer = focus.closest('#list .line')?.dataset.id
  list.replaceChildren()
  if (!peers.length) {
    const empty = make('div', '', 'empty')
    empty.append(icon('devices'), make('span', hub ? '还没有配对的设备。完成配对后，可以在这里管理权限。' : '还没有保存的 Hub。请在上方发起配对。'))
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
    throw Error('本机未启用 Node。请返回工作台，在运行服务的电脑上检查设置。')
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
    nodeHint()
    el('advancedNode').open = false
  }
  if (a.Op === 'relay') {
    el('secret').value = ''
    el('options').open = false
    if (v.Network) { chooseNetwork(true); el('across').focus() }
    el('server').value = v.Managed ? '' : v.Address
  }
  notice({
    approve:reminder ? '已允许，请在对方电脑输入 ' + reminder + ' 确认保存。' : '已允许这台手机连接。请在手机上查看工作台。',
    relay:v.Address ? '中继已启用。检测通过后可生成跨网邀请。' : '已停用中继，保留已配对设备。',
    paths:v.Auto ? '已启用局域网和 Tailscale，后台会自动检测。' : '已保留所选直连。',
    confirm:'已保存。请在「我的 Hub」中选择要连接的电脑。',
    pair:'请求已发出，请在两台电脑上核对数字。',
    deny:'已取消这次配对。', revoke:'已撤销设备授权。', forget:'已移除这个 Hub。',
    manage:a.Manage ? '已允许这台手机管理工作台。' : '已关闭这台手机的管理权限。',
  }[a.Op] || '')
  if (a.Op === 'pair') el('requests').querySelector('input[inputmode]')?.focus()
  if (a.Op === 'invite') el(ready ? (share ? 'copyInvite' : 'copyCode') : 'cancelCode').focus({preventScroll:true})
  if (a.Op === 'cancel-invite') el(across ? 'across' : 'generate').focus({preventScroll:true})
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
    el('notice').textContent = '正在处理…'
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
    const reason = e instanceof TypeError ? '无法连接本机服务。请确认工作台正在运行。' : e.message
    if (a) notice(reason, true)
    else {
      el('loading').hidden = true
      el('offline').hidden = false
      el('offline').firstElementChild.textContent = reason
      el('status').textContent = '本机服务离线'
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
