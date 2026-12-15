import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { PageHeader } from '@/components/layout/PageHeader'
import { DeleteAccountCard } from '@/components/settings/DeleteAccountCard'
import { AlertSettingsCard } from '@/components/settings/AlertSettingsCard'
import { MonthStartCard } from '@/components/settings/MonthStartCard'
import { ThemeCard } from '@/components/settings/ThemeCard'
import { PrivacyCard } from '@/components/settings/PrivacyCard'
import { PushNotificationsCard } from '@/components/settings/PushNotificationsCard'
import { Button, Card, Notice, TextField } from '@/components/ui'
import { useAlertSettings } from '@/hooks/useAlertSettings'
import { useAuth, useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { logout } from '@/services/authService'
import { updateUserProfile } from '@/services/userService'
import { toUserMessage } from '@/utils/firebaseErrors'

export function SettingsPage() {
  const user = useCurrentUser()
  const { profile } = useAuth()
  const { household } = useHousehold()
  const alertSettings = useAlertSettings(household.id)
  const [displayName, setDisplayName] = useState(profile?.displayName ?? '')
  const [status, setStatus] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)

  async function saveProfile() {
    if (!displayName.trim()) return
    try {
      await updateUserProfile(user.uid, { displayName: displayName.trim() })
      setStatus({ tone: 'success', text: 'Profil mis à jour.' })
    } catch (err) {
      setStatus({ tone: 'danger', text: toUserMessage(err) })
    }
  }

  return (
    <div className="stack animate-in">
      <PageHeader title="Paramètres" />

      <ThemeCard />

      <MonthStartCard />

      {alertSettings && <AlertSettingsCard key={household.id} initial={alertSettings} />}

      <PushNotificationsCard />

      <PrivacyCard />

      <Card title="Profil" subtitle={user.email ?? undefined}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void saveProfile()
          }}
        >
          {status && <Notice tone={status.tone}>{status.text}</Notice>}
          <TextField label="Prénom affiché" maxLength={80} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          <Button type="submit" variant="secondary">
            Enregistrer
          </Button>
        </form>
      </Card>

      <Card title="Installer l'application">
        <p className="muted">
          Sur iPhone : Safari → Partager → « Sur l'écran d'accueil ». Sur Android et ordinateur : menu du navigateur → « Installer
          l'application ».
        </p>
      </Card>

      <Button variant="secondary" icon={<LogOut size={18} />} onClick={() => void logout()}>
        Se déconnecter
      </Button>

      <DeleteAccountCard />
    </div>
  )
}
