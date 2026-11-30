import type { Metadata } from "next";
import localFont from "next/font/local";
import { NuqsAdapter } from 'nuqs/adapters/next/app';

import '@/lib/resize-observer-polyfill';
import { AuthContextProvider } from "@/components/providers/auth-context-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { Toaster } from "@/components/ui/sonner"
import { ConfirmModal } from "@/components/modals/confirm";
import { AlertModal } from "@/components/modals/alert";
import { FilesModal } from "@/components/modals/files";
import { AppContextProvider } from "@/contexts/app";
import { SocketEventsListener } from "@/components/socket-events-listener";
import { OverlayInfoCardProvider } from "@/components/overlay-info-card";
import { getSys } from "@/app/actions/sys";
import { getSitesWithoutConfidentialData } from "@/app/actions/sites";
import { getAuthenticatedUserWithRoles, } from "@/app/actions/get-authenticated-user";
import * as opsActions from "@/app/actions/ops";
import * as sysActions from "@/app/actions/sys";
import * as dataKeysActions from '@/app/actions/data-keys';
import * as socketEventsActions from '@/app/actions/socket-events';

import "@/app/globals.css";

const roboto = localFont({
    src: [
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '100',
            style: 'normal',
        },
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '300',
            style: 'normal',
        },
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '400',
            style: 'normal',
        },
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '500',
            style: 'normal',
        },
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '700',
            style: 'normal',
        },
        {
            path: './fonts/Roboto/Roboto.ttf',
            weight: '900',
            style: 'normal',
        },
    ],
    // subsets: ['latin'],
    // weight: ['100', '300', '400', '500', '700', '900'],
}); 

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: "Neotree",
    description: "Neotree",
    icons: [
        {
            media: "(prefers-color-scheme: light)",
            url: '/images/favicon.ico',
            href: '/images/favicon.ico',
        },
        {
            media: "(prefers-color-scheme: dark)",
            url: '/images/favicon.ico',
            href: '/images/favicon.ico',
        },
    ],
};

export default async function RootLayout({
    children,
}: Readonly<{ children: React.ReactNode; }>) {
    const [
        editorDetails,
        authenticatedUser,
        sys,
        sites,
    ] = await Promise.all([
        opsActions.getEditorDetails(),
        getAuthenticatedUserWithRoles(),
        getSys(),
        getSitesWithoutConfidentialData()
    ]);

    return (
        <html lang="en" suppressHydrationWarning>
            <body className={roboto.className} suppressHydrationWarning>
                <NuqsAdapter>
                    <AuthContextProvider>
                        <ThemeProvider
                            attribute="class"
                            defaultTheme="light"
                            enableSystem
                            disableTransitionOnChange
                        >
                            <AppContextProvider
                                {...opsActions}
                                {...sysActions}
                                {...editorDetails}
                                {...authenticatedUser}
                                {...dataKeysActions}
                                {...socketEventsActions}
                                country={process.env.NEXT_PUBLIC_APP_COUNTRY || ''}
                                sites={sites.data || []}
                                sys={sys}
                                getSites={getSitesWithoutConfidentialData}
                            >
                                {children}

                                <SocketEventsListener
                                    events={[
                                        {
                                            name: 'mode_changed',
                                            onEvent: { refreshRouter: true, },
                                        },
                                        {
                                            name: 'update_system',
                                            onEvent: { refreshRouter: true, },
                                        },
                                        {
                                            name: 'data_changed',
                                            onEvent: { refreshRouter: true, },
                                        },

                                    ]}
                                />
                            </AppContextProvider>
                            <Toaster />
                            <ConfirmModal />
                            <AlertModal />
                            <FilesModal />
                            <OverlayInfoCardProvider />
                        </ThemeProvider>
                    </AuthContextProvider>
                </NuqsAdapter>
            </body>
        </html>
    );
}
