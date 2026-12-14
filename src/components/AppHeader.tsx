"use client";

import type { ReactNode } from "react";
import Tabs from "./Tabs";
import ThemeToggle from "./ThemeToggle";
import type { Role } from "@/lib/auth";

/** The bar at the top of every page: title, page tabs, and who is signed in (theme switch, log out). */
export default function AppHeader({ title, subtitle, active, user, extra }: {
  title: string; subtitle?: ReactNode; active: "dashboard" | "targets" | "splits";
  user: { name: string; role: Role }; extra?: ReactNode;
}) {
  const logout = async () => { await fetch("/api/auth/logout", { method: "POST" }); window.location.href = "/login"; };
  return (
    <header className="appbar">
      <div className="brand">
        <h1>{title}</h1>
        {subtitle && <div className="subtitle">{subtitle}</div>}
      </div>
      <Tabs active={active} role={user.role} />
      <div className="account">
        {extra && <span className="muted extra">{extra}</span>}
        <ThemeToggle />
        <span className="who">{user.name} <span className={`badge ${user.role}`}>{user.role.toUpperCase()}</span></span>
        <button type="button" className="ghost" onClick={logout}>Log out</button>
      </div>
    </header>
  );
}
