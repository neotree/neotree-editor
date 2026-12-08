'use client';

import { useState } from "react";
import { InfoIcon } from "lucide-react";

import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const roles = [
    {
        name: 'Super user',
        permissions: [
            'Can do everything',
        ],
    },
    {
        name: 'Admin user',
        permissions: [
            'Can update scripts',
            'Can only view datakeys, not allowed to make changes to the datakey library',
        ],
    },
    {
        name: 'Default user',
        permissions: [
            'View only, cannot make any changes',
        ],
    },
];

export function UserRolesInfoModal() {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Dialog
                open={open}
                onOpenChange={setOpen}
            >
                <DialogTrigger asChild>
                    <div role="button">
                        <InfoIcon className="size-4" />
                    </div>
                </DialogTrigger>

                <DialogContent hideCloseButton className="!flex min-h-0 max-h-[90dvh] flex-col overflow-hidden gap-y-4 p-0 m-0 sm:max-w-xl">
                    <DialogHeader className="shrink-0 border-b border-b-border px-4 py-4">
                        <DialogTitle>User roles</DialogTitle>
                        <DialogDescription className="hidden">{''}</DialogDescription>
                    </DialogHeader>

                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-2">
                        <div className="flex flex-col gap-y-4">
                            {roles.map((r, i) => {
                                const key = `${i}`;
                                return (
                                    <Card key={key}>
                                        <CardHeader>
                                            <CardTitle className="text-lg">{r.name}</CardTitle>
                                        </CardHeader>

                                        <CardContent>                                            
                                            <ul className="list-disc ml-5">
                                                {r.permissions.map((p, j) => {
                                                    const key = `${j}`;
                                                    return (
                                                        <li key={key}>
                                                            {p}
                                                        </li>
                                                    )
                                                })}
                                            </ul>
                                        </CardContent>
                                    </Card>
                                );
                            })}
                        </div>
                    </div>

                    <DialogFooter className="shrink-0 border-t border-t-border px-4 py-2 items-center w-full">
                        <DialogClose asChild>
                            <Button variant="ghost">Close</Button>
                        </DialogClose>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
