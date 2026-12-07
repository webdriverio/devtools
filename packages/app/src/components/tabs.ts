import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import {
  DOCK_TAB_CHANGE_EVENT,
  DOCK_TABS_READY_EVENT,
  OPEN_DOCK_TAB_EVENT
} from '../controller/constants.js'

/** Badge colour variant; `danger` tints the count red (e.g. the Errors tab). */
type BadgeTone = 'default' | 'danger'

const TABS_COMPONENT = 'wdio-devtools-tabs'
@customElement(TABS_COMPONENT)
export class DevtoolsTabs extends Element {
  #activeTab: string | undefined
  /** A tab asked for before it was shown (Compare appears once its baseline arrives), opened when it is; `key` names whose tab it must be. */
  #pendingTab: { label: string; key?: string } | undefined
  #tabList: string[] = []
  #badgeCheckInterval?: number

  // Programmatic tab open (e.g. clicking an element overlay box jumps to A11y).
  // Guarded by activateTab, so only the tabs instance that owns the label reacts.
  #onOpenTab = (e: Event) => {
    const { label, linked, whenMounted, key } =
      (
        e as CustomEvent<{
          label?: string
          linked?: boolean
          whenMounted?: boolean
          key?: string
        }>
      ).detail ?? {}
    if (label && linked) {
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
        background-color: var(--vscode-sideBar-background);
      }

      .tab-btn {
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
      }
      .tab-btn:hover {
        color: var(--vscode-foreground);
      }
      .tab-btn--active {
        color: var(--vscode-foreground);
        font-weight: 600;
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
    `
  ]

  #getTabButton(tabId: string) {
    const tabElement = this.tabs.find(
      (el) => el.getAttribute('label') === tabId
    ) as { badge?: number; badgeTone?: BadgeTone } | undefined
    const badge = tabElement?.badge
    const showBadge = badge && badge > 0
    const badgeClass =
      tabElement?.badgeTone === 'danger'
        ? 'tab-badge tab-badge--danger'
        : 'tab-badge'

    return html`
      <button
        @click="${() => this.activateTab(tabId)}"
        class="tab-btn transition-colors px-4 py-2 border-b-2 flex items-center gap-2 ${
          this.#activeTab === tabId
            ? 'tab-btn--active border-accent'
            : 'border-transparent'
        }"
      >
        <span>${tabId}</span>
        ${
          showBadge
            ? html`<span class="${badgeClass}">${badge}</span>`
            : nothing
        }
      </button>
    `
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

    /**
     * cache tab id in local storage
     */
    if (this.cacheId) {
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

  #openTab(tab: Element, label: string) {
    this.#activeTab = label
    this.tabs.forEach((el) => el.removeAttribute('active'))
    tab.setAttribute('active', '')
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
    setTimeout(() => {
      // wait till innerHTML is parsed; this opens the tab claiming to be active,
      // or the first one
      this.#refreshTabList()

      /**
       * reopen the remembered tab; a label this mount doesn't render is ignored,
       * which leaves the tab opened above in place
       */
      const remembered = this.cacheId && localStorage.getItem(this.cacheId)
      if (remembered) {
        this.activateTab(remembered)
      }
      this.#ready = true
      if (this.linked) {
        window.dispatchEvent(new CustomEvent(DOCK_TABS_READY_EVENT))
      }

      this.requestUpdate()

      // Check for badge changes periodically
      this.#badgeCheckInterval = window.setInterval(() => {
        this.requestUpdate()
      }, 250)
    })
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
    if (this.#badgeCheckInterval) {
      clearInterval(this.#badgeCheckInterval)
    }
  }

  render() {
    return html`
      ${
        this.#tabList.length
          ? html`
              <nav class="flex w-full bg-sideBarBackground shadow-md z-10">
                ${this.#tabList.map((tab) => this.#getTabButton(tab))}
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
      }
    `
  ]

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
