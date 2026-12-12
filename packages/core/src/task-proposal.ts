const SCRIPTS: Record<string, RegExp> = { Korean: /[\uac00-\ud7a3]/, Japanese: /[\u3040-\u30ff]/, Chinese: /[\u4e00-\u9fff]/, English: /[a-z]/i }
export const writtenIn = (text: string, language: string): boolean => !SCRIPTS[language] || SCRIPTS[language].test(text) || !/\p{L}/u.test(text)
export function scriptLanguage(text: string): string {
  const [hangul, kana, han, latin] = ['Korean', 'Japanese', 'Chinese', 'English'].map(language => SCRIPTS[language]!.test(text))
  return hangul ? 'Korean' : kana ? 'Japanese' : han && !latin ? 'Chinese' : latin && !han ? 'English' : ''
}
