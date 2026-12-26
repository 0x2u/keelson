import type { Account } from "@/lib/accounts-core";

/** An account for a test that mocks the session: the owner unless told otherwise. */
export const account = (over: Partial<Account> = {}): Account => ({ id: "owner", login: "owner", name: "Operator", email: null, role: "admin", projects: null, createdAt: 0, disabledAt: null, lastLoginAt: null, hasPassword: true, sso: false, ...over });
