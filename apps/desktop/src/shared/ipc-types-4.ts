export interface SemanticStatusDto {
  status: 'off' | 'loading' | 'indexing' | 'ready' | 'error'
  detail: string
  model: string
}

