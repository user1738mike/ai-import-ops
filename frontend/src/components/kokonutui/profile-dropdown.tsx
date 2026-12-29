"use client";

/**
 * Kokonut UI "profile-dropdown" v2.0.0 — @dorianbaffier, MIT, https://kokonutui.com
 * @github https://github.com/kokonut-labs/kokonutui
 *
 * Adapted in place for ACD Clearance OS, not forked: the trigger-to-panel morph
 * (clip-path driven by motion values), the shared-layout identity that travels
 * from trigger to panel, the two pages, the status and theme rows, the account
 * switcher and the held sign-out are all upstream. What changed, and only what
 * had to:
 *
 *  - `accounts` arrives as props. The demo accounts and sample items are gone.
 *  - `face` and the DiceBear URL builder are gone: that endpoint receives the
 *    user's name, and a customs agency cannot ship names to a third party for
 *    an avatar. Initials only.
 *  - `Account` carries the agency block this product prints: agency name, KRA
 *    PIN and role. A PIN that does not match the KRA shape reads "PIN not set"
 *    in amber rather than an untrusted string.
 *  - The status and theme rows render only when the caller supplies those props.
 *    Neither has a backend here (no presence, no dark palette), so the default
 *    header shows neither rather than a control that does nothing.
 *  - `signOutDisabled` short-circuits the hold gesture: a disabled item cannot
 *    hold, and the reason belongs in its title.
 *  - `collapsed` adds the rail-shaped trigger: a centred avatar alone, which
 *    still opens the full 288px panel, for the 58px icon rail.
 *  - `href` items navigate with React Router's `useNavigate` when the host has a
 *    router, so a menu entry is a client-side route change rather than a full
 *    reload. Outside a router (the component's own tests) the anchor stands.
 *  - Palette: zinc → stone. The panel is light-on-stone by design; dark mode
 *    arrives from the `dark` class on `<html>` (see lib/preferences.ts), and
 *    this file's own surfaces follow it through the `.dark` rules in
 *    styles.css rather than through `dark:` variants, which Tailwind would
 *    otherwise resolve against the OS setting.
 */

import {
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Settings,
  Sun,
  User,
} from "lucide-react";
import {
  animate,
  motion,
  type ValueAnimationTransition,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import {
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";

import { cn, initialsOf as initialsFrom } from "../../lib/utils";

export interface Account {
  id: string;
  name: string;
  email: string;
  /** Shown in the avatar. Defaults to the first letters of `name`. */
  initials?: string;
  /** Plain label shown in the menu header, such as "Pro". */
  plan?: string;
  /** The agency this account acts for. */
  agencyName?: string;
  /** The agency's KRA PIN; blank or malformed renders "PIN not set". */
  kraPin?: string;
  /** The caller's role in that agency. */
  role?: string;
}

export type AccountStatus = "online" | "away" | "busy";
export type AccountTheme = "light" | "dark" | "system";

export interface ProfileMenuItem {
  label: string;
  icon?: ReactNode;
  /** Quiet text on the right, such as a shortcut. */
  value?: string;
  /** Renders the item as a link. Without it the item is a button. */
  href?: string;
  /** Opens `href` in a new tab. */
  external?: boolean;
  onSelect?: () => void;
}

interface ProfileDropdownProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  accounts: Account[];
  defaultAccountId?: string;
  onAccountChange?: (account: Account) => void;
  onAddAccount?: () => void;
  /** Menu entries between the status rows and Switch account. */
  items?: ProfileMenuItem[];
  /** Controlled theme. Leave it out to keep the choice in local state. */
  theme?: AccountTheme;
  defaultTheme?: AccountTheme;
  onThemeChange?: (theme: AccountTheme) => void;
  status?: AccountStatus;
  defaultStatus?: AccountStatus;
  onStatusChange?: (status: AccountStatus) => void;
  /** Called once Sign out has been held for `holdDuration` ms. */
  onSignOut?: () => void;
  holdDuration?: number;
  /** Renders Sign out disabled instead of hold-to-confirm. */
  signOutDisabled?: boolean;
  /** Why Sign out is disabled, as the disabled row's hover text. */
  signOutDisabledReason?: string;
  /**
   * Avatar-only trigger that opens its panel to the right. For narrow hosts
   * such as the collapsed rail, where the 240px identity card cannot fit.
   */
  compact?: boolean;
  /**
   * The rail's icon state: just a centred avatar, `title`d with the account's
   * name, that still opens the full 288px panel.
   */
  collapsed?: boolean;
  /**
   * Extra content inside the compact trigger, beside the avatar. The host owns
   * its visibility, so the rail can hide a name when it collapses to icons.
   */
  triggerExtra?: ReactNode;
  /** Hover text for the narrow trigger; defaults to the account's name. */
  triggerTitle?: string;
}

const STATUSES: {
  id: AccountStatus;
  label: string;
  name: string;
  dot: string;
}[] = [
  { id: "online", label: "Online", name: "Online", dot: "bg-emerald-500" },
  { id: "away", label: "Away", name: "Away", dot: "bg-amber-400" },
  { id: "busy", label: "DND", name: "Do not disturb", dot: "bg-red-500" },
];

const THEMES = [
  { id: "light", label: "Light", Icon: Sun },
  { id: "dark", label: "Dark", Icon: Moon },
  { id: "system", label: "System", Icon: Monitor },
] as const;

const AVATAR_TONES = [
  "bg-indigo-600 text-white",
  "bg-stone-200 text-stone-700",
  "bg-stone-100 text-stone-500 ring-1 ring-stone-200 ring-inset",
];

const KRA_PIN_PATTERN = /^[A-Z][0-9]{9}[A-Z]$/;
const PANEL_W = 288;
const RADIUS = 16;
const SPRING: ValueAnimationTransition<number> = { type: "spring", duration: 0.3, bounce: 0 };
const INDICATOR_SPRING: ValueAnimationTransition<number> = {
  type: "spring",
  duration: 0.25,
  bounce: 0,
};
const INSTANT: ValueAnimationTransition<number> = { duration: 0 };
const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];
const NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

const ITEM_CLASS =
  "flex w-full cursor-default items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-stone-700 outline-none transition-colors duration-100 focus:bg-stone-100 focus:text-stone-950";

type Phase = "closed" | "open" | "closing";
type Page = "main" | "accounts";
type Via = "pointer" | "keyboard";

function initialsOf(account: Account) {
  return account.initials ?? initialsFrom(account.name);
}

function viaOf(event: MouseEvent): Via {
  // A click fired by Enter or Space carries no pointer detail.
  return event.detail === 0 ? "keyboard" : "pointer";
}

/** Focusable rows only: a disabled item must not swallow arrow keys. */
function menuItems(root: HTMLElement | null) {
  if (!root) {
    return [];
  }
  return Array.from(root.querySelectorAll<HTMLElement>("[data-menu-item]")).filter(
    (item) => !item.hasAttribute("disabled"),
  );
}

function sideTarget(items: HTMLElement[], current: HTMLElement, step: number) {
  const row = items.filter((item) => item.dataset.row === current.dataset.row);
  if (row.length < 2) {
    return;
  }
  const index = row.indexOf(current);
  return row[(index + step + row.length) % row.length];
}

function rowTarget(items: HTMLElement[], current: HTMLElement, step: number) {
  const rows = [...new Set(items.map((item) => item.dataset.row))];
  const index = rows.indexOf(current.dataset.row);
  const next = rows[(index + step + rows.length) % rows.length];
  const candidates = items.filter((item) => item.dataset.row === next);
  return candidates.find((item) => item.getAttribute("aria-checked") === "true") ?? candidates[0];
}

/** Where arrow keys move focus: rows go up and down, radios left and right. */
function nextTarget(
  items: HTMLElement[],
  active: Element | null,
  key: string,
): HTMLElement | undefined {
  if (key === "Home") {
    return items[0];
  }
  if (key === "End") {
    return items.at(-1);
  }
  const current = items.find((item) => item === active);
  if (!current) {
    return key === "ArrowUp" ? items.at(-1) : items[0];
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    return sideTarget(items, current, key === "ArrowRight" ? 1 : -1);
  }
  return rowTarget(items, current, key === "ArrowDown" ? 1 : -1);
}

function useControllable<T>(value: T | undefined, fallback: T, onChange?: (next: T) => void) {
  const [local, setLocal] = useState(fallback);
  const set = (next: T) => {
    setLocal(next);
    onChange?.(next);
  };
  return [value ?? local, set] as const;
}

function Avatar({
  account,
  tone,
  status,
  className,
}: {
  account: Account;
  tone: number;
  status?: AccountStatus;
  className?: string;
}) {
  const dot = STATUSES.find((entry) => entry.id === status)?.dot;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative grid shrink-0 select-none place-items-center rounded-full font-mono text-[11px] font-semibold tracking-wide",
        AVATAR_TONES[tone % AVATAR_TONES.length],
        className,
      )}
    >
      {initialsOf(account)}
      {dot ? (
        <span
          className={cn(
            "absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-white transition-colors duration-200",
            dot,
          )}
        />
      ) : null}
    </span>
  );
}

/**
 * The avatar, name and email. Rendered in the trigger while the menu is closed
 * and in the menu header while it is open; shared layout ids let the three
 * pieces travel between the two places.
 */
function Identity({
  uid,
  shared,
  account,
  tone,
  status,
  transition,
  stacked,
  avatarOnly = false,
  avatarClassName = "size-8",
}: {
  uid: string;
  shared: boolean;
  account: Account;
  tone: number;
  status?: AccountStatus;
  transition: ValueAnimationTransition<number>;
  stacked: boolean;
  /** Trigger variant for a narrow host: the avatar alone, still shared. */
  avatarOnly?: boolean;
  /** Size of the avatar in the `avatarOnly` variant. */
  avatarClassName?: string;
}) {
  const hidden = shared ? undefined : "invisible";
  if (avatarOnly) {
    return (
      <motion.span
        className={cn("relative z-20 block", hidden)}
        key={shared ? "avatar-shared" : "avatar-static"}
        layoutId={shared ? `${uid}-avatar` : undefined}
        transition={transition}
      >
        <Avatar account={account} className={avatarClassName} status={status} tone={tone} />
      </motion.span>
    );
  }
  return (
    <span
      className={cn(
        "flex min-w-0",
        stacked ? "flex-col items-start gap-3" : "items-center gap-2.5",
      )}
    >
      <motion.span
        className={cn("relative z-20 block", hidden)}
        key={shared ? "avatar-shared" : "avatar-static"}
        layoutId={shared ? `${uid}-avatar` : undefined}
        transition={transition}
      >
        <Avatar
          account={account}
          className={stacked ? "size-10" : "size-8"}
          status={status}
          tone={tone}
        />
      </motion.span>
      <span className="flex min-w-0 flex-col text-left">
        <motion.span
          className={cn(
            "relative z-20 block truncate text-sm leading-5 font-medium text-stone-900",
            hidden,
          )}
          key={shared ? "name-shared" : "name-static"}
          layoutId={shared ? `${uid}-name` : undefined}
          title={account.name}
          transition={transition}
        >
          {account.name}
        </motion.span>
        <motion.span
          className={cn("relative z-20 block truncate text-xs leading-4 text-stone-500", hidden)}
          key={shared ? "email-shared" : "email-static"}
          layoutId={shared ? `${uid}-email` : undefined}
          title={account.email}
          transition={transition}
        >
          {account.email || "No email on file"}
        </motion.span>
      </span>
    </span>
  );
}

function Separator() {
  return <hr className="mx-2.5 my-1.5 h-px border-0 bg-stone-100" />;
}

/** The agency block this product prints under the identity: agency, PIN, role. */
function AgencyBlock({ account }: { account: Account }) {
  const pin = account.kraPin ?? "";
  const pinIsValid = KRA_PIN_PATTERN.test(pin);
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 px-2.5 pt-1 pb-2">
      <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">Agency</dt>
      <dd className="truncate text-[12px] text-stone-700" title={account.agencyName}>
        {account.agencyName || "No agency on file"}
      </dd>
      <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">PIN</dt>
      <dd>
        {pinIsValid ? (
          <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
            {pin}
          </span>
        ) : (
          <span
            className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700"
            title="Add the agency KRA PIN in Settings"
          >
            PIN not set
          </span>
        )}
      </dd>
      <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">Role</dt>
      <dd className="truncate text-[12px] text-stone-700 capitalize">{account.role || "member"}</dd>
    </dl>
  );
}

function HoldSignOut({
  duration,
  onComplete,
}: {
  duration: number;
  onComplete: (via: Via) => void;
}) {
  const [holding, setHolding] = useState(false);
  const [done, setDone] = useState(false);
  const [nudge, setNudge] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const nudgeTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(nudgeTimer.current);
    },
    [],
  );

  const start = (via: Via) => {
    if (timer.current !== undefined || done) {
      return;
    }
    window.clearTimeout(nudgeTimer.current);
    setNudge(false);
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      setDone(true);
      onComplete(via);
    }, duration);
  };

  const cancel = () => {
    if (timer.current === undefined) {
      return;
    }
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    setNudge(true);
    nudgeTimer.current = window.setTimeout(() => setNudge(false), 1400);
  };

  const label = (
    <>
      <LogOut className="size-4" />
      <span className="flex-1">Sign out</span>
      <span className="text-xs opacity-60">{nudge ? "Keep holding" : "Hold"}</span>
    </>
  );

  return (
    <button
      className={cn(ITEM_CLASS, "relative touch-none text-red-700 select-none")}
      data-menu-item=""
      data-row="sign-out"
      onBlur={cancel}
      onClick={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!event.repeat) {
            start("keyboard");
          }
        }
      }}
      onKeyUp={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          cancel();
        }
      }}
      onPointerCancel={cancel}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        start("pointer");
      }}
      onPointerUp={cancel}
      role="menuitem"
      tabIndex={-1}
      type="button"
    >
      {label}
      <span className="sr-only">, press and hold to confirm</span>
      {/* The fill: an inverted copy of the row, revealed left to right. */}
      <span
        aria-hidden="true"
        className="absolute inset-0 flex items-center gap-2.5 rounded-[10px] bg-stone-900 px-2.5 text-stone-50"
        style={{
          clipPath:
            holding || done ? "inset(0 0 0 0 round 10px)" : "inset(0 100% 0 0 round 10px)",
          transition: holding
            ? `clip-path ${duration}ms linear`
            : "clip-path 240ms cubic-bezier(0.23, 1, 0.32, 1)",
        }}
      >
        {label}
      </span>
    </button>
  );
}

function DisabledSignOut({ reason }: { reason: string }) {
  return (
    <button
      className={cn(ITEM_CLASS, "cursor-not-allowed text-red-700 opacity-50")}
      data-menu-item=""
      data-row="sign-out"
      disabled
      role="menuitem"
      tabIndex={-1}
      title={reason}
      type="button"
    >
      <LogOut className="size-4" />
      <span className="flex-1">Sign out</span>
    </button>
  );
}

function StatusRow({
  status,
  onChange,
}: {
  status: AccountStatus;
  onChange: (status: AccountStatus) => void;
}) {
  return (
    <fieldset
      aria-label="Status"
      className="m-0 flex min-w-0 items-center justify-between border-0 py-1 pr-1 pl-2.5"
    >
      <span className="text-[13px] text-stone-500">Status</span>
      <span className="flex">
        {STATUSES.map((entry) => {
          const checked = entry.id === status;
          return (
            <button
              aria-checked={checked}
              aria-label={entry.name}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-stone-500 outline-none transition-colors duration-100 focus:bg-stone-100 aria-checked:text-stone-900"
              data-menu-item=""
              data-row="status"
              key={entry.id}
              onClick={() => onChange(entry.id)}
              role="menuitemradio"
              tabIndex={-1}
              type="button"
            >
              <span
                className={cn(
                  "size-2 rounded-full transition-colors duration-200",
                  checked ? entry.dot : "bg-stone-300",
                )}
              />
              {entry.label}
            </button>
          );
        })}
      </span>
    </fieldset>
  );
}

function ThemeRow({
  uid,
  theme,
  onChange,
  reduced,
}: {
  uid: string;
  theme: AccountTheme;
  onChange: (theme: AccountTheme) => void;
  reduced: boolean;
}) {
  return (
    <fieldset
      aria-label="Theme"
      className="m-0 flex min-w-0 items-center justify-between border-0 py-1 pr-1 pl-2.5"
    >
      <span className="text-[13px] text-stone-500">Theme</span>
      <span className="flex rounded-[10px] bg-stone-100 p-0.5">
        {THEMES.map(({ id, label, Icon }) => {
          const checked = id === theme;
          return (
            <button
              aria-checked={checked}
              aria-label={label}
              className="relative grid h-7 w-9 place-items-center rounded-lg text-stone-500 outline-none transition-colors duration-150 hover:text-stone-800 focus-visible:ring-2 focus-visible:ring-stone-400 aria-checked:text-stone-900"
              data-menu-item=""
              data-row="theme"
              key={id}
              onClick={() => onChange(id)}
              role="menuitemradio"
              tabIndex={-1}
              type="button"
            >
              {checked ? (
                <motion.span
                  className="absolute inset-0 rounded-lg bg-white shadow-[0_1px_2px_rgb(0_0_0/0.08)]"
                  layoutId={`${uid}-theme`}
                  transition={reduced ? INSTANT : INDICATOR_SPRING}
                />
              ) : null}
              <Icon className="relative size-3.5" />
            </button>
          );
        })}
      </span>
    </fieldset>
  );
}

function LinkItem({
  item,
  index,
  onSelect,
  navigate,
}: {
  item: ProfileMenuItem;
  index: number;
  onSelect: (event: MouseEvent, run?: () => void) => void;
  /** Router push for internal `href`s. Absent outside a router. */
  navigate?: (to: string) => void;
}) {
  const inner = (
    <>
      <span className="text-stone-500">{item.icon}</span>
      <span className="flex-1">{item.label}</span>
      {item.value ? <span className="font-mono text-[11px] text-stone-500">{item.value}</span> : null}
    </>
  );
  const common = {
    className: ITEM_CLASS,
    "data-menu-item": "",
    "data-row": `item-${index}`,
    onClick: (event: MouseEvent) => onSelect(event, item.onSelect),
    role: "menuitem",
    tabIndex: -1,
  } as const;
  if (item.href && navigate && !item.external) {
    // An in-app route: push it, then run the morph-out from the trigger, so the
    // menu never causes a full document load.
    return (
      <button
        {...common}
        onClick={(event) =>
          onSelect(event, () => {
            item.onSelect?.();
            navigate(item.href ?? "/");
          })
        }
        type="button"
      >
        {inner}
      </button>
    );
  }
  if (item.href) {
    return (
      <a
        {...common}
        href={item.href}
        {...(item.external && { rel: "noopener noreferrer", target: "_blank" })}
      >
        {inner}
      </a>
    );
  }
  return (
    <button {...common} type="button">
      {inner}
    </button>
  );
}

/**
 * The item rows, with React Router wired in when the host has one. It is a
 * separate component because `useNavigate` throws outside a router, and this
 * menu is rendered both inside the shell and, in its own tests, on its own.
 */
function MenuItems({
  items,
  onSelect,
}: {
  items: ProfileMenuItem[];
  onSelect: (event: MouseEvent, run?: () => void) => void;
}) {
  const navigate = useNavigate();
  return (
    <>
      {items.map((item, index) => (
        <LinkItem
          index={index}
          item={item}
          key={item.label}
          navigate={navigate}
          onSelect={onSelect}
        />
      ))}
    </>
  );
}

export default function ProfileDropdown({
  accounts,
  defaultAccountId,
  onAccountChange,
  onAddAccount,
  items = [],
  theme: themeProp,
  defaultTheme = "system",
  onThemeChange,
  status: statusProp,
  defaultStatus = "online",
  onStatusChange,
  onSignOut,
  holdDuration = 1200,
  signOutDisabled = false,
  signOutDisabledReason = "Sign-out not configured",
  compact = false,
  collapsed = false,
  triggerTitle,
  triggerExtra,
  className,
  ...props
}: ProfileDropdownProps) {
  const uid = useId();
  const inRouter = useInRouterContext();
  const reduced = useReducedMotion() === true;
  const [phase, setPhase] = useState<Phase>("closed");
  const [instant, setInstant] = useState(false);
  const [page, setPage] = useState<Page>("main");
  const [openSeq, setOpenSeq] = useState(0);
  const [accountId, setAccountId] = useState(defaultAccountId ?? accounts[0]?.id);
  const [theme, setTheme] = useControllable(themeProp, defaultTheme, onThemeChange);
  const [status, setStatus] = useControllable(statusProp, defaultStatus, onStatusChange);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const accountsRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>("closed");
  phaseRef.current = phase;
  const openIntent = useRef<{ focus: "first" | "last" | "menu"; resume: boolean }>({
    focus: "menu",
    resume: false,
  });
  const pageFocus = useRef<"first" | "switch" | null>(null);
  const closeSeq = useRef(0);
  const targetH = useRef(0);

  // The panel's visible box. The two surface layers (border and fill) and the
  // content all clip to it, so the menu grows out of the trigger's own
  // rectangle without any layout work per frame.
  const w = useMotionValue(0);
  const h = useMotionValue(0);
  const pageX = useMotionValue(0);
  const bodyOpacity = useMotionValue(1);
  // The clip starts as a trigger-sized rect in one corner of the panel and
  // springs out to fill it. The rect and the panel's own anchor have to name the
  // same corner or the menu appears to grow out of the wrong place: upstream
  // anchors top-right, for a trigger at the end of a top bar; the rail's menu is
  // in the top-left of the shell, so panel and clip both start there and grow
  // down and to the right.
  const outerClipRight = useMotionTemplate`inset(0px 0px calc(100% - ${h}px) calc(100% - ${w}px) round ${RADIUS}px)`;
  const outerClipLeft = useMotionTemplate`inset(0px calc(100% - ${w}px) calc(100% - ${h}px) 0px round ${RADIUS}px)`;
  const innerClipRight = useMotionTemplate`inset(1px 1px calc(100% - ${h}px + 1px) calc(100% - ${w}px + 1px) round ${RADIUS - 1}px)`;
  const innerClipLeft = useMotionTemplate`inset(1px calc(100% - ${w}px + 1px) calc(100% - ${h}px + 1px) 1px round ${RADIUS - 1}px)`;
  // Both narrow shapes are anchored to the trigger's top-left corner.
  const narrow = compact || collapsed;
  const outerClip = narrow ? outerClipLeft : outerClipRight;
  const innerClip = narrow ? innerClipLeft : innerClipRight;
  const pageTransform = useMotionTemplate`translate3d(${pageX}px, 0, 0)`;

  const account = accounts.find((entry) => entry.id === accountId) ?? accounts[0] ?? {
    id: "guest",
    name: "Signed out",
    email: "",
  };
  const tone = Math.max(0, accounts.indexOf(account));
  const others = accounts.filter((entry) => entry.id !== account.id);
  const sharedTransition = instant ? INSTANT : SPRING;
  const sharedInPanel = phase === "open";
  const menuId = `${uid}-menu`;

  const pageEl = (target: Page) => (target === "main" ? mainRef.current : accountsRef.current);

  const openMenu = (via: Via, focus: "first" | "last" | "menu") => {
    if (phaseRef.current === "open") {
      return;
    }
    openIntent.current = { focus, resume: phaseRef.current === "closing" };
    closeSeq.current += 1;
    setInstant(via === "keyboard" || reduced);
    setPage("main");
    setPhase("open");
    setOpenSeq((seq) => seq + 1);
  };

  const closeMenu = (via: Via, returnFocus: boolean) => {
    if (phaseRef.current !== "open") {
      return;
    }
    const trigger = triggerRef.current;
    if (returnFocus) {
      trigger?.focus({ preventScroll: true });
    }
    if (via === "keyboard" || reduced || !trigger) {
      setInstant(true);
      setPhase("closed");
      return;
    }
    setInstant(false);
    setPhase("closing");
    const seq = ++closeSeq.current;
    animate(bodyOpacity, 0, { duration: 0.12, ease: EASE_OUT });
    animate(w, trigger.offsetWidth, SPRING);
    animate(h, trigger.offsetHeight, SPRING).then(() => {
      if (closeSeq.current === seq) {
        setPhase("closed");
      }
    });
  };

  const goTo = (target: Page) => {
    pageFocus.current = target === "accounts" ? "first" : "switch";
    setPage(target);
  };

  const select = (event: MouseEvent, run?: () => void) => {
    run?.();
    closeMenu(viaOf(event), true);
  };

  // Opening: size the clip to the trigger, then spring it out to the menu. A
  // keyboard open skips straight to the end. Keyed on openSeq: this runs once per
  // open, not on every motion-value identity change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const main = mainRef.current;
    if (openSeq === 0 || phaseRef.current !== "open" || !trigger || !main) {
      return;
    }
    pageX.jump(0);
    targetH.current = main.offsetHeight;
    if (instant) {
      w.jump(PANEL_W);
      h.jump(targetH.current);
      bodyOpacity.jump(1);
    } else {
      if (!openIntent.current.resume) {
        w.jump(trigger.offsetWidth);
        h.jump(trigger.offsetHeight);
        bodyOpacity.jump(0);
      }
      animate(w, PANEL_W, SPRING);
      animate(h, targetH.current, SPRING);
      animate(bodyOpacity, 1, { duration: 0.2, delay: 0.05, ease: EASE_OUT });
    }
    const list = menuItems(main);
    const targets = {
      first: list[0],
      last: list.at(-1),
      menu: main.querySelector<HTMLElement>("[role=menu]"),
    };
    targets[openIntent.current.focus]?.focus({ preventScroll: true });
    // Deliberately keyed on the open sequence only: w/h/instant are measured
    // during the animation and must not re-run focus placement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSeq]);

  // Switching pages: push sideways and spring the height to the new page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = pageEl(page);
    if (phaseRef.current !== "open" || !el) {
      return;
    }
    const x = page === "main" ? 0 : -PANEL_W;
    targetH.current = el.offsetHeight;
    if (reduced) {
      pageX.jump(x);
      h.jump(targetH.current);
    } else {
      animate(pageX, x, SPRING);
      animate(h, targetH.current, SPRING);
    }
    const intent = pageFocus.current;
    pageFocus.current = null;
    if (intent === "first") {
      const list = menuItems(el);
      const checked = list.find((item) => item.getAttribute("aria-checked") === "true");
      (checked ?? list[0])?.focus({ preventScroll: true });
    } else if (intent === "switch") {
      el.querySelector<HTMLElement>("[data-switch]")?.focus({ preventScroll: true });
    }
    // Keyed on the page change; focus must not move while a page animates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Keep the height in step if a page's content changes size while open.
  useEffect(() => {
    if (phase !== "open") {
      return;
    }
    const observer = new ResizeObserver(() => {
      const el = pageEl(page);
      if (!el || phaseRef.current !== "open") {
        return;
      }
      const next = el.offsetHeight;
      if (Math.abs(next - targetH.current) < 0.5) {
        return;
      }
      targetH.current = next;
      animate(h, next, reduced ? INSTANT : SPRING);
    });
    for (const el of [mainRef.current, accountsRef.current]) {
      if (el) {
        observer.observe(el);
      }
    }
    return () => observer.disconnect();
  }, [h, page, phase, reduced]);

  // A press anywhere outside closes, with the morph.
  useEffect(() => {
    if (phase !== "open") {
      return;
    }
    const onDown = (event: globalThis.PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        closeMenu("pointer", false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      closeMenu("keyboard", true);
      return;
    }
    if (page === "accounts" && event.key === "Backspace") {
      event.preventDefault();
      goTo("main");
      return;
    }
    if (!NAV_KEYS.has(event.key)) {
      return;
    }
    event.preventDefault();
    const active = document.activeElement;
    const target = nextTarget(menuItems(pageEl(page)), active, event.key);
    if (target) {
      target.focus({ preventScroll: true });
    } else if (page === "accounts" && event.key === "ArrowLeft") {
      goTo("main");
    } else if (
      event.key === "ArrowRight" &&
      active instanceof HTMLElement &&
      active.dataset.switch !== undefined
    ) {
      goTo("accounts");
    }
  };

  // Hovering an item focuses it, so pointer and keyboard share one highlight.
  const onPanelPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-menu-item]");
    if (item && !item.hasAttribute("disabled") && document.activeElement !== item) {
      item.focus({ preventScroll: true });
    }
  };

  return (
    <div
      className={cn("relative isolate inline-block", phase !== "closed" && "z-50", className)}
      ref={wrapperRef}
      {...props}
    >
      <button
        aria-controls={sharedInPanel ? menuId : undefined}
        aria-expanded={sharedInPanel}
        aria-haspopup="menu"
        aria-label="Open profile menu"
        title={narrow ? (triggerTitle ?? account.name) : undefined}
        className={cn(
          "flex w-auto items-center gap-2.5 rounded-full border border-stone-200 bg-white p-1 pr-1.5 text-left outline-none transition-colors duration-150 hover:border-stone-300 hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white",
          !narrow && "xl:w-60 xl:rounded-2xl xl:p-2 xl:pr-3",
          collapsed && "mx-auto size-10 justify-center rounded-full p-0",
        )}
        onClick={(event) => {
          const via = viaOf(event);
          openMenu(via, via === "keyboard" ? "first" : "menu");
        }}
        onKeyDown={(event) => {
          // Enter still held from signing out must not open it again.
          if (event.repeat && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openMenu("keyboard", event.key === "ArrowDown" ? "first" : "last");
          }
        }}
        ref={triggerRef}
        type="button"
      >
        <span className={cn("min-w-0", collapsed ? "flex-none" : "flex-1")}>
          {compact || collapsed ? (
            <span className="flex items-center">
              <Identity
                account={account}
                avatarClassName={collapsed ? "size-10" : "size-8"}
                avatarOnly
                shared={!sharedInPanel}
                stacked={false}
                status={statusProp ? status : undefined}
                tone={tone}
                transition={sharedTransition}
                uid={uid}
              />
            </span>
          ) : (
            <>
              <span className="hidden xl:block">
                <Identity
                  account={account}
                  shared={!sharedInPanel}
                  stacked={false}
                  status={statusProp ? status : undefined}
                  tone={tone}
                  transition={sharedTransition}
                  uid={uid}
                />
              </span>
              <span className="block xl:hidden">
                <Avatar account={account} className="size-8" tone={tone} />
              </span>
            </>
          )}
        </span>
        {compact && !collapsed && triggerExtra ? (
          <span className="min-w-0 flex-1 text-left">{triggerExtra}</span>
        ) : null}
        <ChevronsUpDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-stone-400 transition-opacity duration-150",
            narrow ? "hidden" : "hidden xl:block",
            phase !== "closed" && "opacity-0",
          )}
        />
      </button>

      {phase === "closed" ? null : (
        <div
          className={cn(
            "pointer-events-none absolute z-10",
            narrow ? "top-0 left-0" : "top-0 right-0",
          )}
          style={{ width: PANEL_W }}
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 [filter:drop-shadow(0_12px_24px_rgb(0_0_0/0.08))_drop-shadow(0_2px_4px_rgb(0_0_0/0.04))]"
          >
            <motion.div className="absolute inset-0 bg-stone-200" style={{ clipPath: outerClip }} />
            <motion.div className="absolute inset-0 bg-white" style={{ clipPath: innerClip }} />
          </div>
          <motion.div
            className={cn("relative", sharedInPanel && "pointer-events-auto")}
            onKeyDown={onPanelKeyDown}
            onPointerMove={onPanelPointerMove}
            style={{ clipPath: innerClip }}
          >
            <motion.div className="flex w-max items-start" style={{ transform: pageTransform }}>
              <div
                className={cn(
                  "shrink-0 p-1.5 transition-opacity duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  page !== "main" && "opacity-0",
                )}
                {...(page !== "main" ? { inert: "" } : {})}
                ref={mainRef}
                style={{ width: PANEL_W }}
              >
                <div className="flex items-start justify-between px-2.5 pt-2.5">
                  <Identity
                    account={account}
                    shared={sharedInPanel}
                    stacked
                    status={statusProp ? status : undefined}
                    tone={tone}
                    transition={sharedTransition}
                    uid={uid}
                  />
                  {account.plan ? (
                    <motion.span
                      className="shrink-0 pt-0.5 text-xs text-stone-500"
                      style={{ opacity: bodyOpacity }}
                    >
                      {account.plan}
                    </motion.span>
                  ) : null}
                </div>
                <AgencyBlock account={account} />
                <motion.div
                  aria-label={`Account menu for ${account.name}`}
                  className="outline-none"
                  id={menuId}
                  role="menu"
                  style={{ opacity: bodyOpacity }}
                  tabIndex={-1}
                >
                  {/* Nothing fake: these rows only exist when a caller has real
                      presence or a real theme to control. */}
                  {statusProp ? <StatusRow onChange={setStatus} status={status} /> : null}
                  {themeProp ? (
                    <ThemeRow onChange={setTheme} reduced={reduced} theme={theme} uid={uid} />
                  ) : null}
                  {statusProp || themeProp ? <Separator /> : null}
                  {inRouter ? (
                    <MenuItems items={items} onSelect={select} />
                  ) : (
                    items.map((item, index) => (
                      <LinkItem index={index} item={item} key={item.label} onSelect={select} />
                    ))
                  )}
                  {accounts.length > 1 ? (
                    <button
                      aria-expanded={page === "accounts"}
                      aria-haspopup="menu"
                      className={ITEM_CLASS}
                      data-menu-item=""
                      data-row="switch"
                      data-switch=""
                      onClick={() => goTo("accounts")}
                      role="menuitem"
                      tabIndex={-1}
                      type="button"
                    >
                      <span className="flex -space-x-1.5">
                        {others.slice(0, 2).map((entry) => (
                          <Avatar
                            account={entry}
                            className="size-5 text-[7px] tracking-normal ring-2 ring-white"
                            key={entry.id}
                            tone={accounts.indexOf(entry)}
                          />
                        ))}
                      </span>
                      <span className="flex-1">Switch agency</span>
                      <ChevronRight className="size-4 text-stone-400" />
                    </button>
                  ) : null}
                  {accounts.length === 1 && onAddAccount ? (
                    <button
                      className={ITEM_CLASS}
                      data-menu-item=""
                      data-row="add"
                      onClick={(event) => select(event, onAddAccount)}
                      role="menuitem"
                      tabIndex={-1}
                      type="button"
                    >
                      <Plus className="size-4 text-stone-500" />
                      Add agency
                    </button>
                  ) : null}
                  <Separator />
                  {signOutDisabled ? (
                    <DisabledSignOut reason={signOutDisabledReason} />
                  ) : (
                    <HoldSignOut
                      duration={holdDuration}
                      onComplete={(via) => {
                        onSignOut?.();
                        closeMenu(via, true);
                      }}
                    />
                  )}
                </motion.div>
              </div>

              <div
                className={cn(
                  "shrink-0 p-1.5 transition-opacity duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  page !== "accounts" && "opacity-0",
                )}
                {...(page !== "accounts" ? { inert: "" } : {})}
                ref={accountsRef}
                style={{ width: PANEL_W }}
              >
                <motion.div
                  aria-label="Switch agency"
                  className="outline-none"
                  role="menu"
                  style={{ opacity: bodyOpacity }}
                  tabIndex={-1}
                >
                  <button
                    className={cn(ITEM_CLASS, "gap-1.5 pl-1.5 font-medium")}
                    data-menu-item=""
                    data-row="back"
                    onClick={() => goTo("main")}
                    role="menuitem"
                    tabIndex={-1}
                    type="button"
                  >
                    <ChevronLeft className="size-4 text-stone-400" />
                    <span className="sr-only">Back to </span>
                    Switch agency
                  </button>
                  <Separator />
                  {accounts.map((entry, index) => {
                    const checked = entry.id === account.id;
                    return (
                      <button
                        aria-checked={checked}
                        className={ITEM_CLASS}
                        data-menu-item=""
                        data-row={`account-${entry.id}`}
                        key={entry.id}
                        onClick={() => {
                          if (!checked) {
                            setAccountId(entry.id);
                            onAccountChange?.(entry);
                          }
                          goTo("main");
                        }}
                        role="menuitemradio"
                        tabIndex={-1}
                        type="button"
                      >
                        <Avatar
                          account={entry}
                          className="size-7"
                          status={checked && statusProp ? status : undefined}
                          tone={index}
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-stone-900" title={entry.name}>
                            {entry.name}
                          </span>
                          <span className="truncate text-xs text-stone-500" title={entry.email}>
                            {entry.agencyName || entry.email}
                          </span>
                        </span>
                        {checked ? <Check className="size-4 text-indigo-600" /> : null}
                      </button>
                    );
                  })}
                  {onAddAccount ? (
                    <>
                      <Separator />
                      <button
                        className={ITEM_CLASS}
                        data-menu-item=""
                        data-row="add"
                        onClick={(event) => select(event, onAddAccount)}
                        role="menuitem"
                        tabIndex={-1}
                        type="button"
                      >
                        <span className="grid size-7 place-items-center rounded-full border border-dashed border-stone-300 text-stone-500">
                          <Plus className="size-3.5" />
                        </span>
                        <span className="flex-1">New importer agency</span>
                      </button>
                    </>
                  ) : null}
                </motion.div>
              </div>
            </motion.div>
          </motion.div>
        </div>
      )}
    </div>
  );
}

/** Icons re-exported so the header can build `items` without another import. */
export const PROFILE_ITEM_ICONS = {
  settings: <Settings className="size-4" />,
  clients: <Building2 className="size-4" />,
  shortcuts: <Keyboard className="size-4" />,
  account: <User className="size-4" />,
} as const;
