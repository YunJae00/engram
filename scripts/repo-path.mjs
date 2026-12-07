import nodePath from 'node:path'

export const repoPath = (root, file, path = nodePath) => path.relative(root, file).split(path.sep).join('/')
