import { Alert, Button, Group } from '@mantine/core';
import React from 'react';

import { Label } from '~/components/common/Label';

export function CatalogEditConflict({
    resolve,
    dirty,
    disabled,
}: {
    resolve?: (keepEdits: boolean) => void;
    dirty: boolean;
    disabled: boolean;
}) {
    return (
        <Alert color="yellow" role="alert">
            {resolve ? (
                <>
                    <Label>The data changed while you were editing. Review the latest values and try again.</Label>
                    <Group mt="xs" gap="xs">
                        <Button
                            type="button"
                            size="xs"
                            variant="default"
                            disabled={disabled}
                            onClick={() => resolve(false)}
                        >
                            <Label>Use latest values</Label>
                        </Button>
                        {dirty && (
                            <Button
                                type="button"
                                size="xs"
                                variant="light"
                                disabled={disabled}
                                onClick={() => resolve(true)}
                            >
                                <Label>Keep my edits</Label>
                            </Button>
                        )}
                    </Group>
                </>
            ) : (
                <Label>This item was renamed, moved or removed. Reopen it from the updated list to continue.</Label>
            )}
        </Alert>
    );
}
