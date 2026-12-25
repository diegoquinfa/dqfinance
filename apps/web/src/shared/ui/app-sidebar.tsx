import { Link } from '@tanstack/react-router'
import { m } from '#/shared/i18n'
import { railFor } from '#/shared/navigation'
import { Logo } from '#/shared/ui/logo'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
} from '#/shared/ui/sidebar'

/**
 * The desktop rail: every destination with its mono label under its group, collapsible to icons.
 * Below `xl` the shell keeps the top bar and the bottom bar, so this never renders.
 */
export function AppSidebar({ admin = false }: { admin?: boolean }) {
  return (
    <nav aria-label={m.nav_main()}>
      <Sidebar collapsible="icon" className="border-r border-line">
        <SidebarHeader className="h-16 shrink-0 flex-row items-center border-b border-line px-5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2">
          <Link to="/overview" aria-label={m.app_name()} className="flex items-center">
            <Logo className="group-data-[collapsible=icon]:hidden" />
            <img src="/logo-mark.svg" alt="" aria-hidden className="hidden h-7 w-auto group-data-[collapsible=icon]:block" />
          </Link>
        </SidebarHeader>

        <SidebarContent>
          {railFor(admin).map((group) => (
            <SidebarGroup key={group.id} className="px-3 py-3 first:pt-4">
              <p id={`nav-${group.id}`} className="label-mono px-2 pb-2 text-muted-foreground group-data-[collapsible=icon]:sr-only">
                {group.label()}
              </p>
              <SidebarMenu aria-labelledby={`nav-${group.id}`} className="gap-0.5">
                {group.items.map(({ to, label, icon: Icon }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton asChild tooltip={label()} className="h-9 px-2 text-soft">
                      <Link
                        to={to}
                        className="relative before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-signal before:opacity-0 data-[status=active]:text-ink data-[status=active]:before:opacity-100"
                      >
                        <Icon aria-hidden strokeWidth={1.5} />
                        <span className="label-mono group-data-[collapsible=icon]:sr-only">{label()}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </SidebarContent>

        <SidebarFooter className="border-t border-line p-3 group-data-[collapsible=icon]:p-2">
          <SidebarTrigger label={m.nav_toggle_sidebar()} className="text-muted-foreground hover:text-ink" />
        </SidebarFooter>
        <SidebarRail label={m.nav_toggle_sidebar()} />
      </Sidebar>
    </nav>
  )
}
