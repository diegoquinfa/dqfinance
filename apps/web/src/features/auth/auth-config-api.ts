import { useQuery } from '@tanstack/react-query'
import { api, unwrap } from '#/shared/api'

/** What this server allows before sign-in: password reset, who may register, and the guest demo. */
export function useAuthConfig() {
  return useQuery({
    queryKey: ['auth-config'],
    queryFn: async () => await unwrap(api.api['auth-config'].$get()),
    staleTime: 5 * 60_000,
  })
}

type AuthConfig = NonNullable<ReturnType<typeof useAuthConfig>['data']>

/**
 * Whether to offer "Create an account". The first account is always allowed: it becomes the administrator.
 * Until the config loads (or if it fails) the link stays, and the server refuses a closed sign-up anyway.
 */
export const signUpOffered = (config: AuthConfig | undefined) =>
  !config || config.needsSetup || config.registrationMode !== 'closed'
