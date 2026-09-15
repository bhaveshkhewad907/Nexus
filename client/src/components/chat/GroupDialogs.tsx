"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, Users, UserPlus, Crown, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { addGroupMembers, changeGroupRole, createGroup, fetchGroupDetails, leaveGroup, removeGroupMember, renameGroup, searchUsers, transferGroupOwnership } from "@/lib/api";
import { getErrorMessage } from "@/lib/errors";
import type { AuthenticatedUser, ChatData, GroupMembership, UserProfile } from "@/types/chat";

const Feedback = ({ error, success }: { error?: unknown; success?: string }) => (
  <p role={error ? "alert" : "status"} className={`text-xs ${error ? "text-red-600" : "text-emerald-600"}`}>
    {error ? getErrorMessage(error) : success}
  </p>
);

export function NewGroupDialog({ onCreated }: { onCreated: (chat: ChatData) => void }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false); const [name, setName] = useState(""); const [search, setSearch] = useState("");
  const [results, setResults] = useState<UserProfile[]>([]); const [selected, setSelected] = useState<UserProfile[]>([]);
  const searchMutation = useMutation({ mutationFn: searchUsers, onSuccess: setResults });
  const createMutation = useMutation({ mutationFn: () => createGroup(name.trim(), selected.map((u) => u._id)), onSuccess: (chat) => {
    queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => [chat, ...old.filter((item) => item._id !== chat._id)]);
    setOpen(false); setName(""); setSearch(""); setResults([]); setSelected([]); onCreated(chat);
  }});
  const valid = name.trim().length >= 2 && selected.length >= 1;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" variant="outline" size="icon" className="h-10 w-10 rounded-xl" aria-label="Create a group"><Users className="h-4 w-4" /></Button></DialogTrigger>
    <DialogContent className="rounded-2xl sm:max-w-lg">
      <DialogHeader><DialogTitle className="text-xl">New group</DialogTitle><DialogDescription className="leading-6">Choose at least one other person. You will be the owner.</DialogDescription></DialogHeader>
      <label className="space-y-2 text-sm font-medium">Group name<Input className="h-11 rounded-xl" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); createMutation.reset(); }} aria-invalid={name.length > 0 && name.trim().length < 2} aria-describedby="group-name-help" /></label>
      <p id="group-name-help" className="text-xs text-zinc-500">Use 2–80 characters. Select at least one other member.</p>
      {name.length > 0 && name.trim().length < 2 && <p role="alert" className="text-xs text-red-600">Group name must be at least 2 characters.</p>}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (search.trim()) searchMutation.mutate(search.trim()); }}>
        <label className="sr-only" htmlFor="group-user-search">Search users</label><Input id="group-user-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or email" />
        <Button type="submit" size="icon" aria-label="Search users" disabled={searchMutation.isPending}>{searchMutation.isPending ? <Loader2 className="animate-spin" /> : <Search />}</Button>
      </form>
      {searchMutation.isError && <Feedback error={searchMutation.error} />}
      {selected.length > 0 && <div aria-label="Selected members" className="flex flex-wrap gap-2">{selected.map((person) => <button type="button" key={person._id} onClick={() => setSelected((old) => old.filter((u) => u._id !== person._id))} className="rounded-full bg-teal-100 px-3 py-1 text-xs text-teal-900" aria-label={`Remove ${person.name}`}>{person.name} ×</button>)}</div>}
      <div className="max-h-44 space-y-1 overflow-y-auto" aria-live="polite">{results.map((person) => {
        const chosen = selected.some((u) => u._id === person._id); return <button type="button" key={person._id} disabled={chosen} onClick={() => setSelected((old) => [...old, person])} className="flex w-full items-center justify-between rounded-lg p-2 text-left hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-[#1D2632]"><span><span className="block font-medium">{person.name}</span><span className="text-xs text-zinc-500">{person.email}</span></span><UserPlus className="h-4 w-4" /></button>;
      })}</div>
      {createMutation.isError && <Feedback error={createMutation.error} />}
      <Button type="button" disabled={!valid || createMutation.isPending} onClick={() => createMutation.mutate()}>{createMutation.isPending && <Loader2 className="animate-spin" />}Create group</Button>
    </DialogContent>
  </Dialog>;
}

export function GroupSettingsDialog({ chat, user, onChanged, onLeft }: { chat: ChatData; user: AuthenticatedUser; onChanged: (chat: ChatData) => void; onLeft: () => void }) {
  const queryClient = useQueryClient(); const [open, setOpen] = useState(false); const [name, setName] = useState(chat.chatName);
  const { data: onlineUserIds = [] } = useQuery<string[]>({ queryKey: ["presence"], queryFn: async () => [], initialData: [], enabled: false });
  const [search, setSearch] = useState(""); const [results, setResults] = useState<UserProfile[]>([]); const [feedback, setFeedback] = useState("");
  const details = useQuery({ queryKey: ["group", chat._id], queryFn: () => fetchGroupDetails(chat._id), enabled: open });
  const authoritative = details.data; const memberships = useMemo(() => authoritative?.memberships ?? [], [authoritative?.memberships]);
  const myRole = memberships.find((m) => m.user._id === user._id)?.role;
  const canManage = myRole === "owner" || myRole === "admin";
  const searchMutation = useMutation({ mutationFn: searchUsers, onSuccess: setResults });
  const apply = (updated: ChatData, message: string) => { setFeedback(message); queryClient.setQueryData(["group", chat._id], updated); queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => old.map((item) => item._id === updated._id ? updated : item)); onChanged(updated); };
  const action = useMutation({ mutationFn: async ({ kind, member, role }: { kind: string; member?: GroupMembership | UserProfile; role?: "admin" | "member" }) => {
    if (kind === "rename") return renameGroup(chat._id, name.trim());
    if (kind === "add") return addGroupMembers(chat._id, [(member as UserProfile)._id]);
    if (kind === "remove") return removeGroupMember(chat._id, (member as GroupMembership).user._id);
    if (kind === "transfer") return transferGroupOwnership(chat._id, (member as GroupMembership).user._id);
    return changeGroupRole(chat._id, (member as GroupMembership).user._id, role!);
  }, onSuccess: (updated, vars) => apply(updated, vars.kind === "add" ? "Member added." : "Group updated.") });
  const leaveMutation = useMutation({ mutationFn: () => leaveGroup(chat._id), onSuccess: () => { queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => old.filter((item) => item._id !== chat._id)); setOpen(false); onLeft(); } });
  const existing = useMemo(() => new Set(memberships.map((m) => m.user._id)), [memberships]);
  return <Dialog open={open} onOpenChange={(next) => { setOpen(next); setFeedback(""); }}>
    <DialogTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label="Open group information"><Users /></Button></DialogTrigger>
    <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
      <DialogHeader><DialogTitle className="text-xl">Group information</DialogTitle><DialogDescription className="leading-6">Review members, roles, and conversation settings.</DialogDescription></DialogHeader>
      {details.isLoading ? <p role="status"><Loader2 className="inline animate-spin" /> Loading group…</p> : details.isError ? <><Feedback error={details.error} /><Button variant="outline" onClick={() => void details.refetch()}>Retry</Button></> : <>
        <p className="text-xs font-medium uppercase text-zinc-500">Your role: {myRole}</p>
        {canManage && <div className="flex gap-2"><label className="flex-1 text-xs">Group name<Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label><Button className="self-end" disabled={name.trim().length < 2 || action.isPending} onClick={() => action.mutate({ kind: "rename" })}>Save</Button></div>}
        <ul className="space-y-2" aria-label="Group members">{memberships.map((member) => <li key={member.user._id} className="flex flex-wrap items-center gap-2 rounded-lg border p-2 dark:border-[#2B3643]"><span className="min-w-0 flex-1"><span className="flex items-center gap-2 truncate font-medium">{member.user.name}{onlineUserIds.includes(member.user._id) && <span className="h-2 w-2 rounded-full bg-emerald-500" aria-label="Online" />}</span><span className="flex items-center gap-1 text-xs capitalize text-zinc-500">{member.role === "owner" ? <Crown className="h-3 w-3" /> : member.role === "admin" ? <Shield className="h-3 w-3" /> : null}{member.role}</span></span>
          {myRole === "owner" && member.user._id !== user._id && <><Button size="sm" variant="outline" onClick={() => action.mutate({ kind: "role", member, role: member.role === "admin" ? "member" : "admin" })}>{member.role === "admin" ? "Demote" : "Promote"}</Button><Button size="sm" variant="outline" onClick={() => action.mutate({ kind: "transfer", member })}>Make owner</Button></>}
          {canManage && member.user._id !== user._id && member.role === "member" && <Button size="sm" variant="outline" onClick={() => confirm(`Remove ${member.user.name}?`) && action.mutate({ kind: "remove", member })}>Remove</Button>}
        </li>)}</ul>
        {canManage && <div className="space-y-2 border-t pt-3 dark:border-[#2B3643]"><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (search.trim()) searchMutation.mutate(search.trim()); }}><Input aria-label="Search users to add" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Add a person" /><Button type="submit" size="icon" aria-label="Search"><Search /></Button></form>{results.filter((r) => !existing.has(r._id)).map((person) => <button type="button" key={person._id} className="flex w-full justify-between rounded p-2 hover:bg-zinc-100 dark:hover:bg-[#1D2632]" onClick={() => action.mutate({ kind: "add", member: person })}>{person.name}<UserPlus className="h-4 w-4" /></button>)}</div>}
        {searchMutation.isError && <Feedback error={searchMutation.error} />}{(action.isError || leaveMutation.isError) && <Feedback error={action.error ?? leaveMutation.error} />}{feedback && <Feedback success={feedback} />}
        {myRole === "owner" && <p className="text-xs text-amber-700 dark:text-amber-300">Transfer ownership to another member before leaving.</p>}
        <Button variant="outline" className="text-red-600" disabled={leaveMutation.isPending || myRole === "owner"} onClick={() => confirm("Leave this group?") && leaveMutation.mutate()}>Leave group</Button>
      </>}
    </DialogContent>
  </Dialog>;
}
