import { redirect } from "next/navigation";

import { getAuthenticatedUser } from "@/app/actions/get-authenticated-user";
import { getLinkedOptionListsOverview } from "@/app/actions/linked-option-lists";
import { Content } from "@/components/content";
import { Title } from "@/components/title";
import { LinkedListsManager } from "./components/manager";

export const dynamic = 'force-dynamic';

export default async function LinkedOptionListsPage() {
    const user = await getAuthenticatedUser();
    if (!user) redirect('/login');

    const overview = await getLinkedOptionListsOverview();

    return (
        <>
            <Title>Linked option lists</Title>

            <Content>
                <LinkedListsManager overview={overview} />
            </Content>
        </>
    );
}
