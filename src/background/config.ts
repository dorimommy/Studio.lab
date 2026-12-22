// Public Supabase client connection parameters (never admin credentials).

export interface AccountConfig {
  readonly url: string;
  readonly publishableKey: string;
}

export const StudioLabAccountConfig: AccountConfig = Object.freeze({
  url: 'https://jkozjzitetlhbtacvuby.supabase.co',
  publishableKey: 'sb_publishable_e0lNT9SyUq_R38lyMToMWQ_gbFh7koL'
});
