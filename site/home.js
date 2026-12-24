// Each step links to a plain screenshot. The tour never connects to a Hub.
const tour = document.querySelector('#demo')
const links = [...tour.querySelectorAll('.steps a')]
const screen = tour.querySelector('.screen')
const frame = screen.querySelector('img')
const retry = screen.querySelector('.retry')
const transport = tour.querySelector('.transport')
const toggle = transport.querySelector('.toggle')
const status = tour.querySelector('[role=status]')
let step = 0
let timer

function show(index) {
  step = (index + links.length) % links.length
  const link = links[step]
  links.forEach(item => item.removeAttribute('aria-current'))
  link.setAttribute('aria-current', 'step')
  retry.hidden = true
  // WebKit can reuse a failed image request until the URL changes.
  const image = new URL(link.href)
  if (link.dataset.retry) image.searchParams.set('retry', link.dataset.retry)
  screen.href = frame.src = image.href
  frame.alt = '放大示例画面 · ' + link.querySelector('strong').textContent
  status.textContent = link.querySelector('span').textContent
}

function pause() {
  clearTimeout(timer)
  timer = undefined
  toggle.querySelector('use').setAttribute('href', '#play')
  toggle.querySelector('span').textContent = step === links.length - 1 ? '重新播放' : '播放演示'
}

function play() {
  toggle.querySelector('use').setAttribute('href', '#pause')
  toggle.querySelector('span').textContent = '暂停演示'
  timer = setTimeout(() => {
    show(step + 1)
    if (step === links.length - 1) pause()
    else play()
  }, 5000)
}

function select(index) {
  show(index)
  pause()
}

links.forEach((link, index) => link.addEventListener('click', event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  select(index)
}))
transport.querySelector('.previous').addEventListener('click', () => select(step - 1))
transport.querySelector('.next').addEventListener('click', () => select(step + 1))
toggle.addEventListener('click', () => {
  if (timer) return pause()
  if (step === links.length - 1) show(0)
  play()
})
document.querySelector('.watch').addEventListener('click', event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  select(0)
  play()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause()
})
frame.addEventListener('load', () => screen.classList.add('fade'))
frame.addEventListener('animationend', () => screen.classList.remove('fade'))
frame.addEventListener('error', () => {
  pause()
  const link = links[step]
  link.dataset.retry = String(Number(link.dataset.retry || 0) + 1)
  retry.hidden = false
  status.textContent = '截图加载失败。可点画面重试，或选择其他步骤。'
  frame.alt = ''
})
screen.addEventListener('click', event => {
  if (retry.hidden || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  select(step)
})
show(0)
transport.hidden = false
tour.classList.add('enhanced')

const copy = document.querySelector('.copy')
if (navigator.clipboard?.writeText) {
  copy.hidden = false
  const command = document.querySelector('.command code')
  const label = copy.querySelector('span')
  let reset
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command.textContent)
      label.textContent = '已复制'
    } catch {
      window.getSelection().selectAllChildren(command)
      label.textContent = '请手动复制'
    }
    copy.nextElementSibling.textContent = label.textContent
    clearTimeout(reset)
    reset = setTimeout(() => { label.textContent = '复制' }, 3000)
  })
}

function revealDetails() {
  const target = document.getElementById(location.hash.slice(1))
  if (target instanceof HTMLDetailsElement) target.open = true
}
window.addEventListener('hashchange', revealDetails)
revealDetails()
