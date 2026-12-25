import {
  ArrowLeftRight,
  CalendarDays,
  ChartNoAxesColumn,
  FileUp,
  House,
  Landmark,
  PiggyBank,
  ReceiptText,
  Repeat,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react'
import { m } from '#/shared/i18n'

/**
 * Every destination of the shell, in the order `DESIGN.md` lists them. Each one says its group in
 * the desktop rail, and whether the mobile bottom bar holds it; the menu lists them all. Adding or
 * reordering a destination happens here and nowhere else.
 */
const destinations = [
  { to: '/overview', label: m.nav_overview, icon: House, group: 'daily', inTabs: true },
  { to: '/transactions', label: m.nav_transactions, icon: ReceiptText, group: 'daily', inTabs: true },
  { to: '/accounts', label: m.nav_accounts, icon: Landmark, group: 'daily', inTabs: true },
  { to: '/calendar', label: m.nav_calendar, icon: CalendarDays, group: 'daily', inTabs: false },
  { to: '/recurring', label: m.nav_recurring, icon: Repeat, group: 'plan', inTabs: true },
  { to: '/budgets', label: m.nav_budgets, icon: ChartNoAxesColumn, group: 'plan', inTabs: false },
  { to: '/savings', label: m.nav_savings, icon: PiggyBank, group: 'plan', inTabs: false },
  { to: '/transfers', label: m.nav_transfers, icon: ArrowLeftRight, group: 'manage', inTabs: false },
  { to: '/contacts', label: m.nav_contacts, icon: Users, group: 'manage', inTabs: false },
  { to: '/transactions/import', label: m.transactions_import, icon: FileUp, group: 'manage', inTabs: false },
  { to: '/admin', label: m.nav_admin, icon: ShieldCheck, group: 'system', inTabs: false, adminOnly: true },
  { to: '/settings', label: m.nav_settings, icon: Settings, group: 'system', inTabs: false },
] as const

const groups = [
  { id: 'daily', label: m.nav_group_daily },
  { id: 'plan', label: m.nav_group_plan },
  { id: 'manage', label: m.nav_group_manage },
  { id: 'system', label: m.nav_group_system },
] as const

const visible = (admin: boolean) =>
  destinations.filter((destination) => !('adminOnly' in destination) || admin)

/** The desktop rail: every destination under its group, in reading order. */
export const railFor = (admin: boolean) =>
  groups.map((group) => ({ ...group, items: visible(admin).filter((destination) => destination.group === group.id) }))

/** The four people open daily; the bottom bar has room for no more. */
export const tabs = destinations.filter((destination) => destination.inTabs)

/** Importing a statement is a task, not a destination, so the menu lists it after the rest. */
export const menuFor = (admin: boolean) => [
  ...visible(admin).filter((destination) => destination.to !== '/transactions/import'),
  ...visible(admin).filter((destination) => destination.to === '/transactions/import'),
]
