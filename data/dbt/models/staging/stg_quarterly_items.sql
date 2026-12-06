with source_items as (
    select
        symbol,
        fiscal_year,
        fiscal_quarter,
        (fiscal_year::integer * 4 + fiscal_quarter::integer) as period_index,
        statement,
        item_code,
        value
    from {{ source('public', 'financial_statements') }}
    where period_type = 'quarter'
      and item_code in (
          'isa22',
          'isa3',
          'isa5',
          'isb38',
          'isi64',
          'bsa53',
          'bsa78'
      )
)

select
    symbol,
    fiscal_year,
    fiscal_quarter,
    period_index,
    statement,
    item_code,
    value
from source_items
