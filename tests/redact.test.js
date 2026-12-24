const { redact } = require('../lib/redact')
let bad = 0
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) bad++ }
const who = { user: 'SomeoneSecret', host: 'SECRET-PC' }
check('plain path', redact('C:\\Users\\Bob Smith\\AppData') === 'C:\\Users\\<user>\\AppData')
check('path inside JSON (doubled backslashes)', !/Bob/.test(redact(JSON.stringify({ g: 'C:\\Users\\Bob\\Games' }))))
check('other drive letter', redact('E:/Users/Bob/x') === 'E:/Users/<user>/x')
check('user name outside the Users folder', redact('D:\\someonesecret\\Games', who) === 'D:\\<user>\\Games')
check('computer name', redact('host SECRET-PC ok', who) === 'host <computer> ok')
check('very short names are left alone', redact('a big log', { user: 'a' }) === 'a big log')
console.log(bad ? 'FAILURES: ' + bad : 'ALL PASSED')
process.exit(bad ? 1 : 0)
