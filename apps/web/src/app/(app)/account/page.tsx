'use client';

import { useRouter } from 'next/navigation';
import { PageHeader } from '@/components/PageHeader';
import { PasswordForm } from '@/components/PasswordForm';
import { clearTokens } from '@/lib/api';
import { useI18n } from '@/lib/i18n-client';

export default function AccountPage(): React.JSX.Element {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <div className="max-w-md">
      <PageHeader title={t('account.title')} />
      <div className="card">
        <PasswordForm
          onDone={() => {
            clearTokens();
            router.replace('/login');
          }}
        />
      </div>
    </div>
  );
}
