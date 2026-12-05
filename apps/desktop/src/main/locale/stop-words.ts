export const STOP_WORDS = /^\s*(멈춰|멈춰\s?줘|멈춰요|그만|그만\s?해|그만\s?해\s?줘|그만해요|중지|중지\s?해|중지\s?해\s?줘|중단|중단\s?해|중단\s?해\s?줘|스톱|취소|취소\s?해|취소\s?해\s?줘|stop|stop it|cancel|cancel it|abort)\s*[.!~]*\s*$/i

export const stopLine = (korean: boolean): string => korean ? '멈췄어요.' : 'Stopped.'

export const stopAsked = (text: string): boolean => STOP_WORDS.test(text)

export const stopLineIn = (said: readonly string[]): string => stopLine(said.some(text => /[가-힣]/.test(text)))
