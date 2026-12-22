import type {
  AccountStatus,
  UserRole,
} from "../models/shared/enums.js";
import type { AccountRecord } from "./accountRepository.js";

export interface AccountDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: AccountStatus;
  emailVerified: boolean;
  googleLinked: boolean;
  createdAt: string;
  updatedAt: string;
}

export function toAccountDto(record: AccountRecord): AccountDto {
  return {
    id: record.id,
    name: record.name,
    email: record.email,
    role: record.role,
    status: record.status,
    emailVerified: record.emailVerified,
    googleLinked: record.googleLinked,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
