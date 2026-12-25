"use client";

import { createContext, useContext, type ReactNode } from "react";
import { mayRole, type Role } from "@/lib/accounts-core";

// What the account that is signed in may do, for the controls: one it may not use is not shown. This is a courtesy, not the
// lock: every action checks again on the server (lib/session.ts, requireSession).

export interface Access {
  role: Role;
  /** Held to some projects: the pages about servers and the whole fleet are closed. */
  limited: boolean;
  name: string;
  login: string;
}

const AccessContext = createContext<Access>({ role: "admin", limited: false, name: "Operator", login: "owner" });

export function AccessProvider({ value, children }: { value: Access; children: ReactNode }) {
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export const useAccess = (): Access => useContext(AccessContext);
export const useCan = (role: Role): boolean => mayRole(useAccess(), role);

/** Its children, for an account that has the role; nothing for another. */
export function Allowed({ role, children }: { role: Role; children: ReactNode }) {
  return useCan(role) ? children : null;
}
