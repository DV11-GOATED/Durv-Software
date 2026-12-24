// Takes personal names out of text before it goes into a diagnostics file.
// Handles any drive letter, and the doubled backslashes that JSON.stringify produces.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function redact(text, { user = '', host = '' } = {}) {
  let out = String(text).replace(/([A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+)[^\\/\r\n"]+/gi, '$1<user>')
  // the same names outside C:\Users too (D:\Alex\Games, window titles, computer name)
  for (const [name, tag] of [[user, '<user>'], [host, '<computer>']]) {
    if (name && name.length >= 3) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${esc(name)}(?![A-Za-z0-9])`, 'gi'), tag)
  }
  return out
}
module.exports = { redact }
