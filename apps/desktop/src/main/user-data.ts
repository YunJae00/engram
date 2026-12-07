import { join } from 'node:path'

const USER_DATA_FOLDER = 'desktop'

export const userDataPath = (appData: string, override?: string): string => override || join(appData, USER_DATA_FOLDER)
