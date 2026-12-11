// A page with two bugs that only show in some orders of events:
// 1. The greeting is drawn when /settings answers, and it assumes /user
//    already has: if /user answers second, it reads "Hello undefined".
// 2. The button is enabled by a timer, not by the data it needs: clicked
//    before /user answers, it shows "Welcome, undefined".
const state = {}
const byId = (id) => document.getElementById(id)

fetch('/user')
  .then((response) => response.json())
  .then((user) => {
    state.user = user
  })

fetch('/settings')
  .then((response) => response.json())
  .then((settings) => {
    byId('greeting').textContent = `${settings.greeting} ${state.user?.name}`
  })

setTimeout(() => {
  byId('continue').disabled = false
}, 150)

byId('continue').addEventListener('click', () => {
  byId('welcome').textContent = `Welcome, ${state.user?.name}`
})
