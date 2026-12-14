'use client';

import { useCallback, useState } from "react";
import { FiAlertTriangle, FiCheckCircle } from "react-icons/fi";

import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useAlertModal } from "@/hooks/use-alert-modal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SafeHtml } from "@/components/safe-html";
  
export function AlertModal() {
    const { 
        isOpen, 
        title, 
        message, 
        variant, 
        buttonLabel, 
        close, 
        onClose, 
        actionLabel,
        onAction,
    } = useAlertModal();

    const closeModal = useCallback(() => {
        onClose?.();
        close();
    }, [close, onClose]);

    return (
        <AlertDialog
            open={isOpen}
            onOpenChange={closeModal}
        >
            <AlertDialogContent className="max-h-[85%] overflow-y-auto sm:max-w-2xl">
                <AlertDialogHeader>
                    <AlertDialogTitle
                        className={cn(
                            !title && 'hidden',
                            variant === 'error' && 'text-red-600 dark:text-red-400',
                            variant === 'warning' && 'text-amber-600 dark:text-amber-400',
                        )}
                    >{title || ''}</AlertDialogTitle>
                    <AlertDialogDescription className="hidden">{''}</AlertDialogDescription>

                    {!!message && (
                        <div
                            className={cn(
                                'flex gap-y-4 flex-col sm:items-start sm:flex-row sm:gap-x-4',
                            )}
                        >
                            {variant === 'error' && (
                                <div className="flex justify-center">
                                    <FiAlertTriangle className="text-red-600 dark:text-red-400 min-w-12 min-h-12 w-12 h-12" />
                                </div>
                            )}

                            {variant === 'warning' && (
                                <div className="flex justify-center">
                                    <FiAlertTriangle className="text-amber-500 dark:text-amber-400 min-w-12 min-h-12 w-12 h-12" />
                                </div>
                            )}

                            {variant === 'success' && (
                                <div className="flex justify-center">
                                    <FiCheckCircle className="text-green-600 dark:text-green-400 min-w-12 min-h-12 w-12 h-12" />
                                </div>
                            )}
                            
                            <div className="flex-1 text-lg">
                                {/* Messages can embed server-built strings containing user data
                                    (display names, entity titles), so they must be sanitized
                                    before being rendered as HTML. whitespace-pre-line keeps
                                    plain-text messages joined with \n readable. */}
                                <SafeHtml className="whitespace-pre-line" html={message} />
                            </div>
                        </div>
                    )}
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <div className="flex justify-end gap-x-2">
                        {!!actionLabel && (
                            <Button
                                variant="destructive"
                                onClick={() => {
                                    close();
                                    onAction?.();
                                }}
                            >{actionLabel}</Button>
                        )}
                        <Button
                            onClick={closeModal}
                            variant="outline"
                        >{buttonLabel}</Button>
                    </div>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
  