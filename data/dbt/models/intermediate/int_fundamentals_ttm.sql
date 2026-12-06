with profiles as (
    select
        cp.symbol,
        cp.company_type,
        cp.issue_shares,
        cp.industry,
        ri.item_code as revenue_item_code
    from {{ source('public', 'company_profiles') }} cp
    inner join {{ source('public', 'instruments') }} i
        on i.symbol = cp.symbol
    left join {{ ref('revenue_items') }} ri
        on ri.company_type = cp.company_type
    where i.kind = 'stock'
),

quarterly_items as (
    select
        qi.symbol,
        qi.fiscal_year,
        qi.fiscal_quarter,
        qi.period_index,
        qi.statement,
        qi.item_code,
        qi.value,
        p.company_type,
        p.revenue_item_code
    from {{ ref('stg_quarterly_items') }} qi
    inner join profiles p
        on p.symbol = qi.symbol
),

all_quarters as (
    select
        symbol,
        fiscal_year,
        fiscal_quarter,
        period_index,
        row_number() over (
            partition by symbol
            order by period_index desc
        ) as quarter_rank
    from (
        select distinct
            symbol,
            fiscal_year,
            fiscal_quarter,
            period_index
        from quarterly_items
    ) distinct_all_quarters
),

latest_quarter as (
    select
        symbol,
        fiscal_year as latest_fiscal_year,
        fiscal_quarter as latest_fiscal_quarter
    from all_quarters
    where quarter_rank = 1
),

income_quarters as (
    select
        symbol,
        period_index,
        row_number() over (
            partition by symbol
            order by period_index desc
        ) as quarter_rank
    from (
        select distinct
            symbol,
            period_index
        from quarterly_items
        where statement = 'income_statement'
    ) distinct_income_quarters
),

latest_income_quarter as (
    select
        symbol,
        period_index as latest_income_period_index
    from income_quarters
    where quarter_rank = 1
),

ttm_window as (
    select
        symbol,
        count(*) = 4
            and (max(period_index) - min(period_index)) = 3 as has_4_consecutive_quarters
    from income_quarters
    where quarter_rank <= 4
    group by symbol
),

ttm_sums as (
    select
        qi.symbol,
        sum(case when qi.item_code = 'isa22' then qi.value end) as net_income_ttm_raw,
        sum(case when qi.item_code = qi.revenue_item_code then qi.value end) as revenue_ttm_raw,
        sum(
            case
                when qi.company_type = 'normal' and qi.item_code = 'isa5' then qi.value
            end
        ) as gross_profit_ttm_raw
    from quarterly_items qi
    inner join income_quarters iq
        on iq.symbol = qi.symbol
       and iq.period_index = qi.period_index
    where qi.statement = 'income_statement'
      and iq.quarter_rank <= 4
    group by qi.symbol
),

latest_income as (
    select
        qi.symbol,
        max(case when qi.item_code = 'isa22' then qi.value end) as latest_net_income,
        max(case when qi.item_code = qi.revenue_item_code then qi.value end) as latest_revenue
    from quarterly_items qi
    inner join latest_income_quarter liq
        on liq.symbol = qi.symbol
       and liq.latest_income_period_index = qi.period_index
    where qi.statement = 'income_statement'
    group by qi.symbol
),

prior_year_quarter as (
    select
        qi.symbol,
        max(case when qi.item_code = 'isa22' then qi.value end) as prior_net_income,
        max(case when qi.item_code = qi.revenue_item_code then qi.value end) as prior_revenue
    from quarterly_items qi
    inner join latest_income_quarter liq
        on liq.symbol = qi.symbol
       and qi.period_index = liq.latest_income_period_index - 4
    where qi.statement = 'income_statement'
    group by qi.symbol
),

balance_quarters as (
    select
        symbol,
        period_index,
        row_number() over (
            partition by symbol
            order by period_index desc
        ) as quarter_rank
    from (
        select distinct
            symbol,
            period_index
        from quarterly_items
        where statement = 'balance_sheet'
    ) distinct_balance_quarters
),

latest_balance as (
    select
        qi.symbol,
        max(case when qi.item_code = 'bsa78' then qi.value end) as equity,
        max(case when qi.item_code = 'bsa53' then qi.value end) as total_assets
    from quarterly_items qi
    inner join balance_quarters bq
        on bq.symbol = qi.symbol
       and bq.period_index = qi.period_index
    where qi.statement = 'balance_sheet'
      and bq.quarter_rank = 1
    group by qi.symbol
)

select
    p.symbol,
    p.company_type,
    p.issue_shares,
    p.industry,
    lq.latest_fiscal_year,
    lq.latest_fiscal_quarter,
    case
        when tw.has_4_consecutive_quarters then ts.net_income_ttm_raw
    end as net_income_ttm,
    case
        when tw.has_4_consecutive_quarters then ts.revenue_ttm_raw
    end as revenue_ttm,
    case
        when tw.has_4_consecutive_quarters and p.company_type = 'normal'
            then ts.gross_profit_ttm_raw
    end as gross_profit_ttm,
    lb.equity,
    lb.total_assets,
    case
        when pyq.prior_revenue is not null
         and pyq.prior_revenue > 0
         and li.latest_revenue is not null
            then (li.latest_revenue - pyq.prior_revenue) / pyq.prior_revenue
    end as revenue_growth_yoy,
    case
        when pyq.prior_net_income is not null
         and pyq.prior_net_income > 0
         and li.latest_net_income is not null
            then (li.latest_net_income - pyq.prior_net_income) / pyq.prior_net_income
    end as profit_growth_yoy
from profiles p
left join latest_quarter lq
    on lq.symbol = p.symbol
left join ttm_window tw
    on tw.symbol = p.symbol
left join ttm_sums ts
    on ts.symbol = p.symbol
left join latest_income li
    on li.symbol = p.symbol
left join latest_balance lb
    on lb.symbol = p.symbol
left join prior_year_quarter pyq
    on pyq.symbol = p.symbol
