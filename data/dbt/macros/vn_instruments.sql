{% macro vn_instruments() -%}
(
    select *
    from {{ source('public', 'instruments') }}
    where market = 'vn'
)
{%- endmacro %}
