// The tables and limits of the accessibility walk: the page script (`accessibilityTreeScript`) embeds them, and the
// reader's port for another tool's DOM snapshots (`packages/trace/src/dom-roles.ts`) imports them.

/** The role an `<input>` takes from its `type`; any other type is a textbox. */
export const INPUT_TYPE_ROLES: Readonly<Record<string, string>> = {
  text: 'textbox',
  search: 'searchbox',
  email: 'textbox',
  url: 'textbox',
  tel: 'textbox',
  password: 'textbox',
  number: 'spinbutton',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  submit: 'button',
  reset: 'button',
  image: 'button',
  file: 'button',
  color: 'button'
}

/** The role a tag takes whatever its attributes or place; a, input, header, footer and section depend on them. */
export const TAG_ROLES: Readonly<Record<string, string>> = {
  button: 'button',
  select: 'combobox',
  textarea: 'textbox',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  img: 'img',
  nav: 'navigation',
  main: 'main',
  aside: 'complementary',
  dialog: 'dialog',
  form: 'form',
  summary: 'button',
  details: 'group',
  progress: 'progressbar',
  meter: 'meter',
  ul: 'list',
  ol: 'list',
  li: 'listitem',
  table: 'table'
}

/** Roles whose name comes only from an attribute or label, never from the text inside them. */
export const CONTAINER_ROLES: readonly string[] = [
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'main',
  'form',
  'region',
  'group',
  'list',
  'listitem',
  'table',
  'row',
  'rowgroup',
  'generic'
]

/** The longest name a node's text or `aria-labelledby` gives it. */
export const ACCESSIBLE_NAME_MAX_CHARS = 200
/** The longest `aria-label` a locator is built from. */
export const ARIA_LABEL_LOCATOR_MAX_CHARS = 200
/** The longest text a text locator is built from. */
export const TEXT_LOCATOR_MAX_CHARS = 120
/** The most steps of a positional locator. */
export const POSITIONAL_LOCATOR_MAX_STEPS = 4
/** How deep below the body the walk goes. */
export const ACCESSIBILITY_WALK_MAX_DEPTH = 200
