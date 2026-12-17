import { useEffect } from 'react'
import { api } from '../api.js'

export function useDimmedTitleBar(): void {
  useEffect(() => { api.dimTitleBar(true); return () => api.dimTitleBar(false) }, [])
}
