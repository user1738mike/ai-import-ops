"use client";

/**
 * Adapted from Kokonut UI "profile-dropdown" v2.0.0 (MIT, @dorianbaffier,
 * https://kokonutui.com). Kept: the trigger-to-panel morph (clip-path driven by
 * motion values), the spring timings, roving focus with arrow/Home/End keys,
 * Escape closing with focus restored to the trigger, outside-press close and
 * hover-focus sync. Changed for ACD Clearance OS: identity arrives as props
 * instead of demo accounts, one account with no switcher page, no theme row, no
 * presence dots, no remote avatar service (a DiceBear face would ship the user's
 * name to a third party), no hold-to-sign-out, and this product's stone/indigo
 * palette instead of zinc/dark.
 */

import { ChevronsUpDown, Keyboard, LogOut, Settings, Building2 } from "lucide-react";
import {
  animate,
  motion,
  type ValueAnimationTransition,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";

import { cn, initialsOf } from "../../lib/utils";

export interface ProfileDropdownProps {
  name: string;
  email: string;
  agencyName: string;
  kraPin: string;
  role: string;
  avatarUrl?: string | null;
  onSignOut?: () => void;
  signOutDisabled?: boolean;
  /** Opens the keyboard-shortcuts overlay owned by the header. */
  onOpenShortcuts?: () => void;
  className?: string;
}

/** KRA PINs are one letter, nine digits, one letter. */
const KRA_PIN_PATTERN = /^[A-Z][0-9]{9}[A-Z]$/;

const PANEL_W = 288;
const RADIUS = 16;
const SPRING: ValueAnimationTransition<number> = { type: "spring", duration: 0.3, bounce: 0 };
const INSTANT: ValueAnimationTransition<number> = { duration: 0 };
const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];
const NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

const ITEM_CLASS =
  "flex w-full cursor-default items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-stone-700 outline-none transition-colors duration-100 focus:bg-stone-100 focus:text-stone-950 focus-visible:ring-2 focus-visible:ring-indigo-500";

type Phase = "closed" | "open" | "closing";

function viaOf(event: MouseEvent): "pointer" | "keyboard" {
  // A click fired by Enter or Space carries no pointer detail.
  return event.detail === 0 ? "keyboard" : "pointer";
}

/** Focusable rows only: a disabled Sign out must not swallow arrow keys. */
function menuItems(root: HTMLElement | null) {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>("[data-menu-item]")).filter(
    (item) => !item.hasAttribute("disabled"),
  );
}

function nextTarget(
  items: HTMLElement[],
  active: Element | null,
  key: string,
): HTMLElement | undefined {
  if (key === "Home") return items[0];
  if (key === "End") return items.at(-1);
  const current = items.find((item) => item === active);
  if (!current) return key === "ArrowUp" ? items.at(-1) : items[0];
  const index = items.indexOf(current);
  const step = key === "ArrowDown" ? 1 : -1;
  return items[(index + step + items.length) % items.length];
}

function Avatar({
  name,
  avatarUrl,
  className,
}: {
  name: string;
  avatarUrl?: string | null;
  className?: string;
}) {
  if (avatarUrl) {
    return (
      <img
        alt=""
        aria-hidden="true"
        className={cn("shrink-0 rounded-full object-cover", className)}
        src={avatarUrl}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 select-none place-items-center rounded-full bg-stone-200 font-mono text-[11px] font-semibold tracking-wide text-stone-700",
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}

function Separator() {
  return <hr className="mx-2.5 my-1.5 h-px border-0 bg-stone-100" />;
}

export default function ProfileDropdown({
  name,
  email,
  agencyName,
  kraPin,
  role,
  avatarUrl,
  onSignOut,
  signOutDisabled = false,
  onOpenShortcuts,
  className,
}: ProfileDropdownProps) {
  const uid = useId();
  const reduced = useReducedMotion() === true;
  const [phase, setPhase] = useState<Phase>("closed");
  const [instant, setInstant] = useState(false);
  const [openSeq, setOpenSeq] = useState(0);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>("closed");
  phaseRef.current = phase;
  const openIntent = useRef<{ focus: "first" | "last" | "menu"; resume: boolean }>({
    focus: "menu",
    resume: false,
  });
  const closeSeq = useRef(0);
  const targetH = useRef(0);

  // The panel's visible box. Border and fill layers and the content all clip to
  // it, so the menu grows out of the trigger's own rectangle frame by frame.
  const w = useMotionValue(0);
  const h = useMotionValue(0);
  const bodyOpacity = useMotionValue(1);
  const outerClip = useMotionTemplate`inset(0px 0px calc(100% - ${h}px) calc(100% - ${w}px) round ${RADIUS}px)`;
  const innerClip = useMotionTemplate`inset(1px 1px calc(100% - ${h}px + 1px) calc(100% - ${w}px + 1px) round ${
    RADIUS - 1
  }px)`;

  const pinIsValid = KRA_PIN_PATTERN.test(kraPin);
  const menuId = `${uid}-menu`;

  const openMenu = useCallback(
    (via: "pointer" | "keyboard", focus: "first" | "last" | "menu") => {
      if (phaseRef.current === "open") return;
      openIntent.current = { focus, resume: phaseRef.current === "closing" };
      closeSeq.current += 1;
      setInstant(via === "keyboard" || reduced);
      setPhase("open");
      setOpenSeq((seq) => seq + 1);
    },
    [reduced],
  );

  const closeMenu = useCallback(
    (via: "pointer" | "keyboard", returnFocus: boolean) => {
      if (phaseRef.current !== "open") return;
      const trigger = triggerRef.current;
      if (returnFocus) trigger?.focus({ preventScroll: true });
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
        if (closeSeq.current === seq) setPhase("closed");
      });
    },
    [bodyOpacity, h, reduced, w],
  );

  const select = (event: MouseEvent, run?: () => void) => {
    run?.();
    closeMenu(viaOf(event), true);
  };

  // Opening: size the clip to the trigger, then spring it out to the menu. A
  // keyboard open skips straight to the end. The motion values and `instant` are
  // stable/derived inputs; `openSeq` is what marks a fresh open.
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const main = mainRef.current;
    if (openSeq === 0 || phaseRef.current !== "open" || !trigger || !main) return;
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
  }, [bodyOpacity, h, instant, openSeq, w]);

  // Keep the height in step if the panel's content changes size while open.
  useEffect(() => {
    if (phase !== "open") return;
    const observer = new ResizeObserver(() => {
      const el = mainRef.current;
      if (!el || phaseRef.current !== "open") return;
      const next = el.offsetHeight;
      if (Math.abs(next - targetH.current) < 0.5) return;
      targetH.current = next;
      animate(h, next, reduced ? INSTANT : SPRING);
    });
    if (mainRef.current) observer.observe(mainRef.current);
    return () => observer.disconnect();
  }, [h, phase, reduced]);

  // A press anywhere outside closes, with the morph.
  useEffect(() => {
    if (phase !== "open") return;
    const onDown = (event: globalThis.PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        closeMenu("pointer", false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [closeMenu, phase]);

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      closeMenu("keyboard", true);
      return;
    }
    if (!NAV_KEYS.has(event.key)) return;
    event.preventDefault();
    const target = nextTarget(menuItems(mainRef.current), document.activeElement, event.key);
    target?.focus({ preventScroll: true });
  };

  // Hovering an item focuses it, so pointer and keyboard share one highlight.
  const onPanelPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") return;
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-menu-item]");
    if (item && !item.hasAttribute("disabled") && document.activeElement !== item) {
      item.focus({ preventScroll: true });
    }
  };

  const open = phase !== "closed";

  return (
    <div
      className={cn("relative isolate inline-block", open && "z-50", className)}
      ref={wrapperRef}
    >
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Open profile menu"
        className="flex items-center gap-1.5 rounded-full border border-stone-200 bg-white p-1 pr-1.5 text-left outline-none transition-colors duration-150 hover:border-stone-300 hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white"
        onClick={(event) => {
          const via = viaOf(event);
          openMenu(via, via === "keyboard" ? "first" : "menu");
        }}
        onKeyDown={(event) => {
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
        <Avatar avatarUrl={avatarUrl} className="size-8" name={name} />
        <ChevronsUpDown
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-stone-400 transition-opacity duration-150",
            open && "opacity-0",
          )}
        />
      </button>

      {phase === "closed" ? null : (
        <div className="pointer-events-none absolute top-0 right-0 z-10" style={{ width: PANEL_W }}>
          <div
            aria-hidden="true"
            className="absolute inset-0 [filter:drop-shadow(0_12px_24px_rgb(0_0_0/0.08))_drop-shadow(0_2px_4px_rgb(0_0_0/0.04))]"
          >
            <motion.div className="absolute inset-0 bg-stone-200" style={{ clipPath: outerClip }} />
            <motion.div className="absolute inset-0 bg-white" style={{ clipPath: innerClip }} />
          </div>
          <motion.div
            className={cn("relative", open && "pointer-events-auto")}
            onKeyDown={onPanelKeyDown}
            onPointerMove={onPanelPointerMove}
            style={{ clipPath: innerClip }}
          >
            <div className="p-1.5" ref={mainRef} style={{ width: PANEL_W }}>
              {/* Identity: who is signed in, for which agency, in what role. */}
              <motion.div className="px-2.5 pt-2.5 pb-2" style={{ opacity: bodyOpacity }}>
                <div className="flex items-start gap-2.5">
                  <Avatar avatarUrl={avatarUrl} className="size-10" name={name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm leading-5 font-medium text-stone-900" title={name}>
                      {name}
                    </p>
                    <p
                      className="truncate text-xs leading-4 text-stone-500"
                      title={email || "No email on file"}
                    >
                      {email || "No email on file"}
                    </p>
                  </div>
                </div>
                <dl className="mt-2.5 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
                  <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
                    Agency
                  </dt>
                  <dd className="truncate text-[12px] text-stone-700" title={agencyName}>
                    {agencyName || "No agency on file"}
                  </dd>
                  <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
                    PIN
                  </dt>
                  <dd>
                    {pinIsValid ? (
                      <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
                        {kraPin}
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
                  <dt className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
                    Role
                  </dt>
                  <dd className="truncate text-[12px] text-stone-700 capitalize">
                    {role || "member"}
                  </dd>
                </dl>
              </motion.div>
              <Separator />
              <motion.div
                aria-label={`Account menu for ${name}`}
                className="outline-none"
                id={menuId}
                role="menu"
                style={{ opacity: bodyOpacity }}
                tabIndex={-1}
              >
                <p className="px-3 pt-1 pb-1 text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
                  Agency
                </p>
                <Link
                  className={ITEM_CLASS}
                  data-menu-item=""
                  onClick={(event) => select(event)}
                  role="menuitem"
                  tabIndex={-1}
                  to="/settings"
                >
                  <span className="text-stone-500">
                    <Settings aria-hidden="true" className="size-4" />
                  </span>
                  <span className="flex-1">Agency settings</span>
                </Link>
                <Link
                  className={ITEM_CLASS}
                  data-menu-item=""
                  onClick={(event) => select(event)}
                  role="menuitem"
                  tabIndex={-1}
                  to="/clients"
                >
                  <span className="text-stone-500">
                    <Building2 aria-hidden="true" className="size-4" />
                  </span>
                  <span className="flex-1">Importer clients</span>
                </Link>
                <button
                  className={ITEM_CLASS}
                  data-menu-item=""
                  onClick={(event) => select(event, onOpenShortcuts)}
                  role="menuitem"
                  tabIndex={-1}
                  type="button"
                >
                  <span className="text-stone-500">
                    <Keyboard aria-hidden="true" className="size-4" />
                  </span>
                  <span className="flex-1">Keyboard shortcuts</span>
                  <span className="font-mono text-[11px] text-stone-500">?</span>
                </button>
                <Separator />
                <button
                  className={cn(
                    ITEM_CLASS,
                    "text-red-700 focus:bg-red-50 focus:text-red-800",
                    signOutDisabled && "cursor-not-allowed opacity-50",
                  )}
                  data-menu-item=""
                  disabled={signOutDisabled}
                  onClick={(event) => select(event, onSignOut)}
                  role="menuitem"
                  tabIndex={-1}
                  title={signOutDisabled ? "Sign-out not configured" : undefined}
                  type="button"
                >
                  <LogOut aria-hidden="true" className="size-4" />
                  <span className="flex-1">Sign out</span>
                </button>
              </motion.div>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
}
