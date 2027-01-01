import { PortalShell } from '@/components/portal-shell';
import { StaffAuthProvider } from '@/components/staff-auth-provider';

export default function OfficerLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <StaffAuthProvider>
      <PortalShell>{children}</PortalShell>
    </StaffAuthProvider>
  );
}
