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
  const hint = hub ? '这里显示本机自测结果。已配对设备优先使用局域网，其次是 Tailscale 和公网中继。'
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
el('showRelay').onclick = () => {
  el('advanced').open = el('options').open = true
  el('server').focus()
}
el('enablePaths').onclick = () => update({Op:'paths', Address:el('network').value})
el('singlePath').onclick = () => confirm('停止其他直连，正在使用这些线路的设备会断开。继续吗？') &&
  update({Op:'paths', Address:el('network').value, Single:true})
function network(n) {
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
  el('problem').textContent = n.Problem || (!choices.length ? '生成 12 位码需连接局域网或 Tailscale。跨网也可在「其他连接方式」使用中继地址和 9 位码。' : '')
  el('generate').disabled = el('refreshCode').disabled = !choices.length
  el('before').hidden = !!n.Code
  el('invite').hidden = !n.Code
  if (n.Code !== invitation) {
    if (invitation && !n.Code && expires <= Date.now()) notice('配对码已过期，可以重新生成。')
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
  el('expires').textContent = seconds
    ? '仅限一台设备 · ' + Math.floor(seconds / 60) + ' 分 ' + String(seconds % 60).padStart(2, '0') + ' 秒后失效'
    : '配对码已失效，请重新生成'
}
setInterval(countdown, 1000)
el('generate').onclick = el('refreshCode').onclick = () => {
  const Address = el('network').value
  if (boundHost && boundHost !== Address && !confirm('更换网络会断开已连接的设备，继续吗？')) return
  update({ Op:'invite', Address, Single:!el('auto').checked })
}
el('cancelCode').onclick = () => update({ Op:'cancel-invite' })
el('copyCode').onclick = async () => {
  try {
    await navigator.clipboard.writeText(invitation)
    notice('配对码已复制，只分享给你要连接的设备。')
  } catch {
    const range = document.createRange()
    range.selectNodeContents(el('phrase'))
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    notice('请手动复制选中的配对码。')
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
  el('addressLabel').textContent = relay ? '中继地址' : 'Hub 地址'
  el('address').placeholder = relay ? 'https://relay.example.org' : 'https://home.example.ts.net'
  el('address').value = addresses[relay ? 'relay' : 'direct']
}
el('direct').onclick = () => mode(false)
el('relay').onclick = () => mode(true)
el('rotate').onclick = () => confirm('更换后旧码和未确认的请求失效，已配对设备保留。') && update({ Op:'rotate' })
el('disable').onclick = () => confirm('断开所有中继连接并清除中继配置？') && update({ Op:'relay' })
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
  const manage = make('input', '')
  manage.type = 'checkbox'
  if (q.Mobile) {
    section.append(make('p', '只确认你手中的手机。配对后，它可以查看消息和会话、派发任务并审批。'))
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
  network(v.Network)
  if (hub) {
    const status = el('relay-status')
    if (status.textContent !== v.Status) status.textContent = v.Status
    const online = v.Status === '中继在线'
    const error = v.Address && !online && v.Status !== '中继连接中'
    status.className = online ? 'status' : error ? 'warn' : ''
    el('relayHint').textContent = v.Address ? (error ? '中继连接异常' : v.Status) : 'Tailscale 与自建中继'
    el('relayHint').classList.toggle('warn', !!error)
    el('code').textContent = v.Code.replace(/(\d{3})(?=\d)/g, '$1 ')
    el('codeHint').textContent = !v.Address
      ? '手机用这 9 位数字配对，需先在下方配置公网中继。已有局域网或 Tailscale 时，可直接扫码或输入 12 位码。'
      : online ? '手机 App 或另一台电脑可输入这 9 位数字和下方中继地址。'
      : '请等中继在线后再用这 9 位数字。已有局域网或 Tailscale 时，可直接扫码或输入 12 位码。'
    el('current').textContent = v.Address || '跨网时可配置自建中继，电脑和手机使用同一地址。'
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
    empty.append(icon('devices'), make('span', hub ? '还没有配对的设备。完成配对后，可以在这里管理权限。' : '还没有保存的 Hub。请在下方发起配对。'))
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
  }
  if (a.Op === 'relay') {
    el('secret').value = ''
    el('options').open = false
    el('server').value = v.Address
  }
  notice({
    approve:reminder ? '已允许，请在对方电脑输入 ' + reminder + ' 确认保存。' : '配对成功，请在手机上继续。',
    paths:v.Auto ? '已启用局域网和 Tailscale，后台会自动检测。' : '已保留所选直连。',
    confirm:'已保存。请在「我的 Hub」中选择要连接的电脑。',
    pair:'请求已发出，请在两台电脑上核对数字。',
    deny:'已取消这次配对。', revoke:'已撤销设备授权。', forget:'已移除这个 Hub。',
    manage:a.Manage ? '已允许这台手机管理工作台。' : '已关闭这台手机的管理权限。',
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
