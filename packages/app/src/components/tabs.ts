import { Element } from '@core/element'
import { html, css, nothing, type TemplateResult } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import { onKeyboardFocus } from '../controller/keyboard.js'
import { PillGlide } from './pill-glide.js'
import { NARROW_PX, tabRailStyles } from './studio/tab-rail-styles.js'
import {
  COMPARE_TAB,
  DOCK_TAB_CHANGE_EVENT,
  DOCK_TABS_READY_EVENT,
  ERRORS_TAB,
  OPEN_DOCK_TAB_EVENT,
  SOURCE_TAB
} from '../controller/constants.js'

/** Badge colour variant; `danger` tints the count red (e.g. the Errors tab). */
type BadgeTone = 'default' | 'danger'

/** A tab to its strip: its count changed. */
const BADGE_CHANGE_EVENT = 'tab-badge-change'

const TABS_COMPONENT = 'wdio-devtools-tabs'
@customElement(TABS_COMPONENT)
export class DevtoolsTabs extends Element {
  #activeTab: string | undefined
  /** A tab asked for before it was shown (Compare appears once its baseline arrives), opened when it is; `key` names whose tab it must be. */
  #pendingTab: { label: string; key?: string } | undefined
  /** A tab the run itself asked for before the strip was built. */
  #unaskedTab?: string
  /** The viewer opened the tab that is open, rather than the run or a link. */
  #asked = false
  #tabList: string[] = []
  readonly pillGlide = new PillGlide(
    this,
    '[role="tablist"]',
    '[aria-selected="true"]'
  )

  // Programmatic tab open (e.g. clicking an element overlay box jumps to A11y).
  // Guarded by activateTab, so only the tabs instance that owns the label reacts.
  #onOpenTab = (e: Event) => {
    const { label, linked, whenMounted, key, unasked, insteadOf } =
      (
        e as CustomEvent<{
          label?: string
          linked?: boolean
          whenMounted?: boolean
          key?: string
          unasked?: boolean
          insteadOf?: string
        }>
      ).detail ?? {}
    if (label && insteadOf) {
      this.#openInstead(label, insteadOf)
    } else if (label && unasked) {
      this.#openUnasked(label)
    } else if (label && linked) {
      this.#openLinkedTab(label)
    } else if (label && !this.activateTab(label, key) && whenMounted) {
      this.#pendingTab = { label, key }
    }
  }

  @property({ type: String })
  cacheId?: string

  /** Announces when its tabs are built and each tab opened since, for the address link (the player's dock). */
  @property({ type: Boolean })
  linked = false

  /** The tabs stand at the right edge, an icon over a name each, and lie down on top where the window is narrow. */
  @property({ type: Boolean, reflect: true })
  rail = false

  #ready = false

  static styles = [
    ...Element.styles,
    css`
      :host {
        width: 100%;
        flex-grow: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        color: var(--vscode-foreground);
      }

      [role='tablist'] {
        position: relative;
        display: flex;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
      }
      nav {
        flex: none;
        min-width: 0;
      }
      slot[name='actions']::slotted(*) {
        flex: none;
      }
      [role='tablist']::before {
        content: '';
        position: absolute;
        top: 5px;
        bottom: 5px;
        left: 4px;
        width: calc(var(--pill-w, 0px) - 8px);
        transform: translateX(var(--pill-x, 0));
        border-radius: 8px;
        background: var(--raised);
      }
      [role='tablist'][data-pill]::before {
        transition:
          transform var(--glide),
          width var(--glide);
      }

      .tab-btn {
        position: relative;
        white-space: nowrap;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
      }
      .tab-btn:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: -6px;
        border-radius: 10px;
      }
      .tab-btn:hover {
        color: var(--vscode-foreground);
      }
      .tab-btn--active {
        color: var(--vscode-foreground);
      }
      .tab-badge {
        font-size: 11px;
        line-height: 1.4;
        padding: 1px 7px;
        border-radius: 999px;
        background: color-mix(
          in srgb,
          var(--vscode-foreground) 10%,
          transparent
        );
        color: var(--vscode-descriptionForeground);
      }
      .tab-badge--danger {
        background: color-mix(
          in srgb,
          var(--vscode-charts-red) 18%,
          transparent
        );
        color: var(--vscode-charts-red);
      }
    `,
    tabRailStyles
  ]

  #getTabButton(tabId: string) {
    const tabElement = this.tabs.find(
      (el) => el.getAttribute('label') === tabId
    ) as Pick<DevtoolsTab, 'badge' | 'badgeTone' | 'icon'> | undefined
    const open = this.#activeTab === tabId
    const badge = tabElement?.badge
    const showBadge = badge && badge > 0
    const badgeClass =
      tabElement?.badgeTone === 'danger'
        ? 'tab-badge tab-badge--danger'
        : 'tab-badge'

    return html`
      <button
        role="tab"
        aria-selected="${open}"
        tabindex="${open ? 0 : -1}"
        @click="${() => this.activateTab(tabId)}"
        class="tab-btn transition-colors px-4 py-2 flex items-center gap-2 ${
          open ? 'tab-btn--active' : ''
        }"
      >
        ${this.rail ? tabElement?.icon : nothing}
        <span>${tabId}</span>
        ${
          showBadge
            ? html`<span class="${badgeClass}">${badge}</span>`
            : nothing
        }
      </button>
    `
  }

  // Arrow keys move between tabs, as in any tab list, and not through the trace behind it.
  #onTabKey = (event: KeyboardEvent) => {
    const at = this.#tabList.indexOf(this.#activeTab ?? '')
    const last = this.#tabList.length - 1
    const after = at === last ? 0 : at + 1
    const before = at <= 0 ? last : at - 1
    const next = {
      ArrowRight: after,
      ArrowLeft: before,
      ...(this.rail ? { ArrowDown: after, ArrowUp: before } : {}),
      Home: 0,
      End: last
    }[event.key]
    if (next === undefined || !onKeyboardFocus(event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.activateTab(this.#tabList[next])
    void this.updateComplete.then(() =>
      this.shadowRoot
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus()
    )
  }

  get tabs() {
    if (!this.shadowRoot) {
      return []
    }
    const slot = [...Array.from(this.shadowRoot.querySelectorAll('slot'))].find(
      (s) => !s.hasAttribute('name')
    )
    if (!slot) {
      return []
    }
    return slot.assignedElements({ flatten: true }) as Element[]
  }

  get updateComplete(): Promise<boolean> {
    return super.updateComplete.then(() => {
      const tab = this.querySelector(`[slot="${this.#activeTab}"]`)
      if (tab) {
        tab.setAttribute('active', '')
      }
      return true
    })
  }

  /** Opens the tab labelled `tabId`, and with `key` only the one rendered for it (`data-key`); false when this strip has none. */
  activateTab(tabId: string, key?: string): boolean {
    const activeTab = this.tabs.find(
      (el) =>
        el.getAttribute('label') === tabId &&
        (key === undefined || el.getAttribute('data-key') === key)
    )
    if (!activeTab) {
      return false
    }
    this.#pendingTab = undefined
    this.#openTab(activeTab, tabId)
    this.#asked = true

    /**
     * cache tab id in local storage; what failed is shown by the run that
     * failed, so the next one does not open on an empty list of errors
     */
    if (this.cacheId && tabId !== ERRORS_TAB) {
      localStorage.setItem(this.cacheId, tabId)
    }
    if (this.linked && this.#ready) {
      window.dispatchEvent(
        new CustomEvent<string>(DOCK_TAB_CHANGE_EVENT, { detail: tabId })
      )
    }
    return true
  }

  // Not remembered: a link opened once must not decide the tab every later trace opens on.
  #openLinkedTab(name: string) {
    const tab = this.linked
      ? this.tabs.find(
          (el) => el.getAttribute('label')?.toLowerCase() === name.toLowerCase()
        )
      : undefined
    const label = tab?.getAttribute('label')
    if (tab && label) {
      this.#openTab(tab, label)
    }
  }

  // Not remembered either, and never over a comparison, which the viewer asked for.
  #openUnasked(label: string) {
    const tab = this.tabs.find((el) => el.getAttribute('label') === label)
    if (!this.#ready) {
      this.#unaskedTab = label
    } else if (
      tab &&
      this.#activeTab !== label &&
      this.#activeTab !== COMPARE_TAB &&
      this.#pendingTab?.label !== COMPARE_TAB
    ) {
      this.#openTab(tab, label)
    }
  }

  /** Takes the place of `open`, unless the viewer opened that themselves. */
  #openInstead(label: string, open: string) {
    if (this.#asked || this.#activeTab !== open) {
      return
    }
    this.#openUnasked(label)
    if (this.linked && this.#activeTab === label) {
      window.dispatchEvent(
        new CustomEvent<string>(DOCK_TAB_CHANGE_EVENT, { detail: label })
      )
    }
  }

  /** Nothing failed any more in what is shown: an empty list of errors makes way for the source. */
  #leaveErrors() {
    if (this.#activeTab === ERRORS_TAB) {
      this.#openUnasked(SOURCE_TAB)
    }
  }

  #openTab(tab: Element, label: string) {
    this.#activeTab = label
    this.#asked = false
    this.tabs.forEach((el) => el.removeAttribute('active'))
    tab.setAttribute('active', '')
    this.dispatchEvent(new CustomEvent<string>('tab-open', { detail: label }))
    this.requestUpdate()
  }

  // A conditional tab (Compare) can unmount while it is the open one, and a
  // remembered label can name a tab this mount never renders — both would leave
  // the strip with no panel open. The cached choice is left as the user set it.
  // A tab rendered again as a new element (Compare for another test) stays open.
  #openFallbackTabWhenActiveIsGone() {
    const open = this.tabs.find(
      (el) => el.getAttribute('label') === this.#activeTab
    )
    if (open && this.#activeTab) {
      if (!open.hasAttribute('active')) {
        this.#openTab(open, this.#activeTab)
      }
      return
    }
    const fallback =
      this.tabs.find((el) => el.hasAttribute('active')) ?? this.tabs[0]
    const label = fallback?.getAttribute('label')
    if (fallback && label) {
      this.#openTab(fallback, label)
    }
  }

  #refreshTabList() {
    this.#tabList = this.tabs
      .map((el) => el.getAttribute('label') as string)
      .filter(Boolean)
    if (this.#pendingTab) {
      this.activateTab(this.#pendingTab.label, this.#pendingTab.key)
    }
    this.#openFallbackTabWhenActiveIsGone()
    this.requestUpdate()
  }

  connectedCallback() {
    super.connectedCallback()
    window.addEventListener(OPEN_DOCK_TAB_EVENT, this.#onOpenTab)
    this.addEventListener(BADGE_CHANGE_EVENT, this.#onBadgeChange)
    setTimeout(() => {
      // wait till innerHTML is parsed; this opens the tab claiming to be active,
      // or the first one
      this.#refreshTabList()

      /**
       * reopen the remembered tab; a label this mount doesn't render is ignored,
       * which leaves the tab opened above in place
       */
      const remembered = this.cacheId && localStorage.getItem(this.cacheId)
      if (remembered && remembered !== ERRORS_TAB) {
        this.activateTab(remembered)
      }
      this.#ready = true
      if (this.#unaskedTab) {
        this.#openUnasked(this.#unaskedTab)
      }
      if (this.linked) {
        window.dispatchEvent(new CustomEvent(DOCK_TABS_READY_EVENT))
      }

      this.requestUpdate()
    })
  }

  #onBadgeChange = (event: Event) => {
    const tab = event.target as DevtoolsTab
    if (tab.getAttribute('label') === ERRORS_TAB && !tab.badge) {
      this.#leaveErrors()
    }
    this.requestUpdate()
  }

  firstUpdated() {
    // Refresh the tab list whenever the light-DOM slot contents change —
    // e.g. a conditionally-rendered tab like Compare mounting/unmounting
    // after the user clicks Preserve & Rerun.
    const slot = this.shadowRoot?.querySelector(
      'slot:not([name])'
    ) as HTMLSlotElement | null
    slot?.addEventListener('slotchange', () => this.#refreshTabList())
  }

  disconnectedCallback() {
    super.disconnectedCallback()
    window.removeEventListener(OPEN_DOCK_TAB_EVENT, this.#onOpenTab)
    this.removeEventListener(BADGE_CHANGE_EVENT, this.#onBadgeChange)
  }

  render() {
    return html`
      ${
        this.#tabList.length
          ? html`
              <nav role="none" class="flex w-full px-1 z-10">
                <div
                  role="tablist"
                  aria-label="Panels"
                  aria-orientation="${
                    this.rail && window.innerWidth >= NARROW_PX
                      ? 'vertical'
                      : nothing
                  }"
                  @keydown="${this.#onTabKey}"
                >
                  ${this.#tabList.map((tab) => this.#getTabButton(tab))}
                </div>
                <slot name="actions"></slot>
              </nav>
            `
          : nothing
      }
      <slot></slot>
    `
  }
}

const TAB_COMPONENT = 'wdio-devtools-tab'
@customElement(TAB_COMPONENT)
export class DevtoolsTab extends Element {
  @property({ type: Number })
  badge?: number

  @property({ type: String })
  badgeTone?: BadgeTone

  /** Drawn over its name in a rail. */
  @property({ attribute: false })
  icon?: TemplateResult

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: none;
        flex-grow: 1;
        min-height: 0;
        overflow-y: auto;
      }

      :host([active]) {
        display: flex;
        opacity: 1;
        transition: opacity 0.16s;
      }
      @starting-style {
        :host([active]) {
          opacity: 0;
        }
      }
    `
  ]

  protected firstUpdated(): void {
    this.setAttribute('role', 'tabpanel')
    this.setAttribute('aria-label', this.getAttribute('label') ?? '')
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has('badge')) {
      this.dispatchEvent(new Event(BADGE_CHANGE_EVENT, { bubbles: true }))
    }
  }

  render() {
    return html` <slot></slot> `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [TABS_COMPONENT]: DevtoolsTabs
    [TAB_COMPONENT]: DevtoolsTab
  }
}
