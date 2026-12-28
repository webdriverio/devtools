import { openedAddress, type CommandLog } from '@wdio/devtools-shared'

const LOOKUP =
  /^(\$\$?|custom\$\$?|react\$\$?|shadow\$\$?|find(Child)?Elements?)$/

/** How the Selenium adapter prints a `By`, its value as JSON; CSS and XPath are told by their look. */
const PRINTED_BY = /^By\.([a-z ]+)\((".*")\)$/

function shownLocator(locator: string | undefined): string | undefined {
  const [, using, value] = PRINTED_BY.exec(locator ?? '') ?? []
  if (!using || !value) {
    return locator
  }
  return /^(css selector|xpath)$/.test(using)
    ? JSON.parse(value)
    : `${using} ${value}`
}

function shownAddress(address: string): string {
  if (!URL.canParse(address)) {
    return address
  }
  const { host, pathname, search, hash } = new URL(address)
  const place = `${pathname}${search}${hash}`
  return place === '/' ? host : place
}

/** How a trace titles a call: `Element.click("#user")`, its one argument quoted but not escaped. */
const TITLED_CALL = /^[A-Z]\w*\.(\w+)\(([\s\S]*)\)$/

/** The argument of a titled call; a protocol call's is JSON, whose locator or address is what says something. */
function shownArgument(quoted: string): string | undefined {
  const argument = quoted.slice(1, -1)
  if (!argument) {
    return undefined
  }
  let shown = argument
  if (argument.startsWith('{')) {
    try {
      const { url, value } = JSON.parse(argument)
      shown = url ?? value
    } catch {
      return argument
    }
  }
  return typeof shown === 'string' && /^https?:/.test(shown)
    ? shownAddress(shown)
    : shown
}

/** An assertion of a trace, its arguments as JSON: `expect.toHaveUrl({"sample":"/secure"}, {"wait":2000})`. */
const TITLED_EXPECT = /^(expect\.\w+)\(([\s\S]+)\)$/

/** The title without what was not asked: how long to wait, and the shell of a matcher such as `stringContaining`. */
function shownExpectation(title: string): string {
  const [, name, printed] = TITLED_EXPECT.exec(title) ?? []
  try {
    const args = (JSON.parse(`[${printed}]`) as unknown[])
      .map((arg) =>
        arg && typeof arg === 'object' && 'sample' in arg ? arg.sample : arg
      )
      .filter((arg) => typeof arg !== 'object')
    return name && args.length
      ? `${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`
      : title
  } catch {
    return title
  }
}

function capitalizeAssertLabel(label: string): string {
  return label.replace(
    /^(assert|expect|verify)\./,
    (_m, prefix: string) =>
      prefix.charAt(0).toUpperCase() + prefix.slice(1) + '.'
  )
}

/** What a row did and what it did it to, read the same from a live run and from a trace. */
export function rowLabel(command: CommandLog): {
  name: string
  target?: string
} {
  const [, method, argument] = TITLED_CALL.exec(command.title ?? '') ?? []
  return method
    ? {
        name: method,
        target: shownLocator(command.selector) ?? shownArgument(argument)
      }
    : {
        name: capitalizeAssertLabel(
          shownExpectation(command.title ?? command.command)
        ),
        target: rowTarget(command)
      }
}

/** `rowLabel` as one line: `click #user`. */
export function actionText(command: CommandLog): string {
  const { name, target } = rowLabel(command)
  return target ? `${name} ${target}` : name
}

/** What a live row acted on, shown after its command: the locator, or the address opened. */
function rowTarget(command: CommandLog): string | undefined {
  if (command.title) {
    return undefined
  }
  const address = openedAddress(command)
  if (address) {
    return shownAddress(address)
  }
  const texts = (command.args ?? []).filter((arg) => typeof arg === 'string')
  return (
    shownLocator(command.selector) ??
    (LOOKUP.test(command.command)
      ? shownLocator(texts[texts.length - 1])
      : undefined)
  )
}
