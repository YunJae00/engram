export function scriptLanguage(text: string): string {
  const hangul = /[\uac00-\ud7a3]/.test(text)
  const kana = /[\u3040-\u30ff]/.test(text)
  const han = /[\u4e00-\u9fff]/.test(text)
  const latin = /[a-z]/i.test(text)
  return hangul ? 'Korean' : kana ? 'Japanese' : han && !latin ? 'Chinese' : latin && !han ? 'English' : ''
}
