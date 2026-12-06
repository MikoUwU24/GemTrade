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
        qi.item_code,
        qi.value,
        p.company_type,
        p.revenue_item_code
    from {{ ref('stg_quarterly_items') }} qi
    inner join profiles p
        on p.symbol = qi.symbol
),

symbol_quarters as (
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
    ) distinct_quarters
),

latest_quarter as (
    select
        symbol,
        fiscal_year as latest_fiscal_year,
        fiscal_quarter as latest_fiscal_quarter,
        period_index as latest_period_index
    from symbol_quarters
    where quarter_rank = 1
),

ttm_window as (
    select
        symbol,
        count(*) = 4
            and (max(period_index) - min(period_index)) = 3 as has_4_consecutive_quarters
    from symbol_quarters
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
    inner join symbol_quarters sq
        on sq.symbol = qi.symbol
       and sq.period_index = qi.period_index
    where sq.quarter_rank <= 4
    group by qi.symbol
),

latest_balance as (
    select
        qi.symbol,
        max(case when qi.item_code = 'bsa78' then qi.value end) as equity,
        max(case when qi.item_code = 'bsa53' then qi.value end) as total_assets,
        max(case when qi.item_code = 'isa22' then qi.value end) as latest_net_income,
        max(case when qi.item_code = qi.revenue_item_code then qi.value end) as latest_revenue
    from quarterly_items qi
    inner join latest_quarter lq
        on lq.symbol = qi.symbol
       and lq.latest_period_index = qi.period_index
    group by qi.symbol
),

prior_year_quarter as (
    select
        qi.symbol,
        max(case when qi.item_code = 'isa22' then qi.value end) as prior_net_income,
        max(case when qi.item_code = qi.revenue_item_code then qi.value end) as prior_revenue
    from quarterly_items qi
    inner join latest_quarter lq
        on lq.symbol = qi.symbol
       and qi.period_index = lq.latest_period_index - 4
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
         and lb.latest_revenue is not null
            then (lb.latest_revenue - pyq.prior_revenue) / pyq.prior_revenue
    end as revenue_growth_yoy,
    case
        when pyq.prior_net_income is not null
         and pyq.prior_net_income > 0
         and lb.latest_net_income is not null
            then (lb.latest_net_income - pyq.prior_net_income) / pyq.prior_net_income
    end as profit_growth_yoy
from profiles p
left join latest_quarter lq
    on lq.symbol = p.symbol
left join ttm_window tw
    on tw.symbol = p.symbol
left join ttm_sums ts
    on ts.symbol = p.symbol
left join latest_balance lb
    on lb.symbol = p.symbol
left join prior_year_quarter pyq
    on pyq.symbol = p.symbol
