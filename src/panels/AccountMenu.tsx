import { LayoutGrid, Loader2, LogOut, UserRound } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { goHome, leaveFor } from "../App"
import { useEditorAccount } from "../store/account"
import { agentBridgeCapability } from "../store/agentBridge"
import { Avatar } from "../ui/Avatar"
import { useDismiss } from "../ui/controls"
import { Tooltip } from "../ui/Tooltip"

const ITEM = "flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] text-ink hover:bg-chrome"

/** Whether a link leaves the editor's origin: such a page opens beside the editor rather than in its place. */
const elsewhere = (href: string) => {
  try {
    return new URL(href, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

function MenuLink({ href, icon, onPick, children }: { href: string; icon: ReactNode; onPick: () => void; children: ReactNode }) {
  const away = elsewhere(href)
  return (
    <a
      role="menuitem"
      href={href}
      target={away ? "_blank" : undefined}
      rel={away ? "noopener noreferrer" : undefined}
      onClick={(e) => {
        onPick()
        // Another origin's page opens beside the editor; a click for a new tab leaves this page as it is.
        if (away || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        // A plain click waits for the last edits to land.
        e.preventDefault()
        leaveFor(href)
      }}
      className={ITEM}
    >
      <span className="text-ink-2">{icon}</span>
      {children}
    </a>
  )
}

function MenuButton({ onClick, icon, children }: { onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <button role="menuitem" onClick={onClick} className={ITEM}>
      <span className="text-ink-2">{icon}</span>
      {children}
    </button>
  )
}

/**
 * Who is signed in, at the right of the top bar (and of the dashboard, where the editor is its own home), and the ways
 * out of the editor that belong to the account: the projects page, account settings and signing out. The items are the
 * host's pages, a full page load, since the session and those pages are the host's, or the host's own actions. Signed
 * out, a button to sign in.
 */
export function AccountMenu() {
  const account = useEditorAccount()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  if (!account || agentBridgeCapability()) return null
  if (account.signIn) {
    return (
      <Tooltip label={account.signingIn ? "Finish signing in in your browser" : "Sign in to Cherry Blossom"} hint={account.signingIn ? "Click to open the sign-in page again" : undefined}>
        <button
          onClick={account.signIn}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-ctl)] bg-brand px-3 text-[12.5px] font-[650] text-white transition-[filter] hover:brightness-110"
        >
          {account.signingIn && <Loader2 size={13} className="animate-spin" />}
          {account.signingIn ? "Signing in…" : "Sign in"}
        </button>
      </Tooltip>
    )
  }
  const { user } = account
  const close = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }
  return (
    <div ref={ref} className="relative shrink-0">
      <Tooltip label="Account" hint={user?.email}>
        <button
          aria-label="Account"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`flex size-8 items-center justify-center rounded-full transition-shadow ${open ? "ring-2 ring-line" : "hover:ring-2 hover:ring-line"}`}
        >
          <Avatar person={user} size="sm" />
        </button>
      </Tooltip>
      {open && (
        <div role="menu" aria-label="Account" className="absolute right-0 top-10 z-30 w-[256px] origin-top-right animate-pop-in rounded-[10px] border border-line bg-surface p-1 shadow-menu">
          <div className="flex items-center gap-2.5 px-2.5 pb-2.5 pt-2">
            <Avatar person={user} size="md" />
            <div className="min-w-0">
              {user?.name && <div className="truncate text-[13px] font-[650] text-ink">{user.name}</div>}
              <div className={`truncate ${user?.name ? "text-[12px] text-ink-2" : "text-[13px] font-[650] text-ink"}`}>{user?.email ?? "Signed in"}</div>
            </div>
          </div>
          <div className="mx-1 mb-1 h-px bg-line" />
          {account.projectsUrl ? (
            <MenuLink href={account.projectsUrl} icon={<LayoutGrid size={15} />} onPick={() => setOpen(false)}>
              All projects
            </MenuLink>
          ) : (
            <MenuButton onClick={close(goHome)} icon={<LayoutGrid size={15} />}>
              All projects
            </MenuButton>
          )}
          <MenuLink href={account.settingsUrl} icon={<UserRound size={15} />} onPick={() => setOpen(false)}>
            Account settings
          </MenuLink>
          <div className="mx-1 my-1 h-px bg-line" />
          {account.signOut ? (
            <MenuButton onClick={close(account.signOut)} icon={<LogOut size={15} />}>
              Sign out
            </MenuButton>
          ) : (
            account.signOutUrl && (
              <MenuLink href={account.signOutUrl} icon={<LogOut size={15} />} onPick={() => setOpen(false)}>
                Sign out
              </MenuLink>
            )
          )}
        </div>
      )}
    </div>
  )
}
