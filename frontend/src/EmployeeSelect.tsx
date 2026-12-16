import { useQuery } from '@tanstack/react-query';
import { readQuery } from './api';
import type { EmployeeOption } from './types';
import { ErrorNotice } from './ui';
import { Select } from './Select';

export function useEmployeeOptions(includeArchived = false, enabled = true) {
  return useQuery({ queryKey: ['employee-options', includeArchived], enabled,
    queryFn: ({ signal }) => readQuery<EmployeeOption[]>(`/employees/options?includeArchived=${includeArchived}`, signal) });
}

export function EmployeeSelect({ value, onChange, includeArchived = false, emptyLabel = '请选择业绩归属员工', label = '业绩归属员工', saved, disabled = false, id, name }: {
  value: string; onChange: (value: string) => void; includeArchived?: boolean; emptyLabel?: string;
  saved?: { accountId: string; employeeNumber: string; nickname: string } | null; disabled?: boolean; id?: string; name?: string; label?: string;
}) {
  const query = useEmployeeOptions(includeArchived);
  const options = query.data || [];
  return <><Select label={label} id={id} name={name} value={value} disabled={disabled || query.isPending} onChange={onChange}>
    <option value="">{query.isPending ? '正在读取员工…' : emptyLabel}</option>
    {saved && !options.some(e => e.accountId === saved.accountId) && <option value={saved.accountId}>{saved.nickname} · {saved.employeeNumber}（历史员工）</option>}
    {options.map(e => <option key={e.accountId} value={e.accountId}>{e.nickname} · {e.employeeNumber}{e.status === 'ARCHIVED' ? '（已归档）' : ''}</option>)}
  </Select><ErrorNotice error={query.error} retry={() => void query.refetch()} /></>;
}
