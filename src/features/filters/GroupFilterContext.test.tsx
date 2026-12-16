import { render, screen } from '@testing-library/react';
import user from '@testing-library/user-event';
import { MockTheme } from '@tests/MockTheme';

import React from 'react';

import { GroupFilterWrapper, useGroupFilter } from './GroupFilterContext';

function TestComponent() {
    const [filter, setFilter] = useGroupFilter();

    return (
        <div>
            <span aria-label="filter-value">{filter}</span>
            <button onClick={() => setFilter('test')}>Set Filter</button>
            <button onClick={() => setFilter('')}>Clear Filter</button>
        </div>
    );
}

describe('<GroupFilterWrapper>', () => {
    it('provides initial filter value', () => {
        render(
            <MockTheme>
                <GroupFilterWrapper initialState="initial">
                    <TestComponent />
                </GroupFilterWrapper>
            </MockTheme>
        );

        expect(screen.getByText('initial')).toBeInTheDocument();
    });

    it('provides empty string as default initial value', () => {
        render(
            <MockTheme>
                <GroupFilterWrapper>
                    <TestComponent />
                </GroupFilterWrapper>
            </MockTheme>
        );

        expect(screen.getByRole('generic', { name: 'filter-value' })).toHaveTextContent('');
    });

    it('keeps the original category selected if its old name is reused', () => {
        const id = '000000000000000000000001';
        const tree = (groups: { id: string; group: string; order: number }[]) => (
            <GroupFilterWrapper initialState="Fruit" groups={groups}>
                <TestComponent />
            </GroupFilterWrapper>
        );
        const { rerender } = render(tree([{ id, group: 'Fruit', order: 0 }]));

        rerender(
            tree([
                { id, group: 'Berries', order: 0 },
                { id: '000000000000000000000002', group: 'Fruit', order: 1 },
            ])
        );

        expect(screen.getByText('Berries')).toBeInTheDocument();
    });

    it('does not select a same-name replacement when the selected category disappears', () => {
        const selected = { id: '000000000000000000000001', group: 'Fruit', order: 0 };
        const tree = (groups: (typeof selected)[]) => (
            <GroupFilterWrapper initialState={selected.group} groups={groups}>
                <TestComponent />
            </GroupFilterWrapper>
        );
        const { rerender } = render(tree([selected]));

        rerender(tree([{ ...selected, id: '000000000000000000000002' }]));

        expect(screen.getByRole('generic', { name: 'filter-value' })).not.toHaveTextContent('Fruit');

        rerender(tree([{ ...selected, group: 'Berries' }]));

        expect(screen.getByRole('generic', { name: 'filter-value' })).toHaveTextContent('Berries');
    });

    it('allows updating filter value', async () => {
        render(
            <MockTheme>
                <GroupFilterWrapper>
                    <TestComponent />
                </GroupFilterWrapper>
            </MockTheme>
        );

        const filterValue = screen.getByRole('generic', { name: 'filter-value' });

        expect(filterValue).toHaveTextContent('');

        await user.click(screen.getByRole('button', { name: 'Set Filter' }));

        expect(filterValue).toHaveTextContent('test');
    });

    it('clears filter value', async () => {
        render(
            <MockTheme>
                <GroupFilterWrapper initialState="fruit">
                    <TestComponent />
                </GroupFilterWrapper>
            </MockTheme>
        );

        await user.click(screen.getByRole('button', { name: 'Clear Filter' }));

        expect(screen.getByRole('generic', { name: 'filter-value' })).toHaveTextContent('');
    });
});
