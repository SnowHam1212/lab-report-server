/** PCの外に出す前に、個人情報や鍵に見える部分を伏せ字にする */
export const mask = (s: string) =>
  s
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '***@***')
    .replace(/\b(xox[a-z]|xapp|sk|gh[pousr]|github_pat|AKIA|AIza)[-_]?[\w-]{10,}/g, '***')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1')
    .replace(/(?<!\d)(\+?\d{1,3}[- ])?0\d{1,4}[- ]\d{1,4}[- ]\d{3,4}(?!\d)/g, '***')
    .replace(/\d{9,}/g, '***')
    .replace(/\b(?=\w*\d)(?=\w*[a-zA-Z])\w{28,}\b/g, '***');
