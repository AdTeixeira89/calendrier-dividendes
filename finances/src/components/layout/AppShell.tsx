import { Fragment, useState } from "react";
import { FullPageSpinner } from "@/components/ui";
import { useHousehold } from "@/hooks/useHousehold";
import { useMonthStart } from "@/hooks/useMonthStart";
import { ThemeSync } from '@/components/settings/ThemeSync'
import { usePrivacyMigration } from "@/hooks/usePrivacyMigration";
import { Outlet } from "react-router-dom";
import { BottomNav } from "./BottomNav";
import { QuickAddSheet } from "./QuickAddSheet";
import { SideNav } from "./SideNav";
import { StatusBanners } from "./StatusBanners";
import { TopBar } from "./TopBar";
import styles from "./AppShell.module.css";

export function AppShell() {
  usePrivacyMigration();
  const { household } = useHousehold();
  // Le jour de début du mois est lu AVANT d'afficher quoi que ce soit ; s'il change, tout l'écran se recalcule.
  const monthStart = useMonthStart(household.id);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const openQuickAdd = () => setQuickAddOpen(true);
  if (monthStart === undefined) return <FullPageSpinner />;
  return (
    <Fragment key={monthStart}>
      <div className={styles.shell}>
        <SideNav onQuickAdd={openQuickAdd} />
        <div className={styles.main}>
          <TopBar />
          <main className={styles.content}>
            <Outlet />
          </main>
        </div>
        <BottomNav />
        <QuickAddSheet
          open={quickAddOpen}
          onClose={() => setQuickAddOpen(false)}
        />
        <StatusBanners />
      <ThemeSync />
      </div>
    </Fragment>
  );
}
