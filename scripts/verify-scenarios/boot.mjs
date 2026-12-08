export async function run(page, { expect }) {
  for (const id of ['list-profile', 'list-search-open', 'list-plus', 'list-tab-people', 'list-tab-chats', 'list-settings']) await expect(page.getByTestId(id)).toBeVisible()
  return { ok: true, evidence: `list window with profile, search, plus, tabs and settings visible; title "${await page.title()}"` }
}
