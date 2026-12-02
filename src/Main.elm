module Main exposing (main)

import Browser
import Html exposing (..)
import Html.Attributes exposing (..)


main : Program () () Never
main =
    Browser.sandbox
        { init = ()
        , update = \msg _ -> never msg
        , view = \_ -> view
        }


docsUrl : String
docsUrl =
    "docs/index.html"


specUrl : String
specUrl =
    "spec/specification.ru.html"


repo : String
repo =
    "https://github.com/ixionlang/ixion"


view : Html Never
view =
    div []
        [ a [ href "#main", class "skip-link" ] [ text "К содержимому" ]
        , header [ class "home-masthead" ]
            [ div [ class "site-header home-header wrap" ]
                [ a [ href "#", class "brand", attribute "aria-label" "Ixion — главная" ] [ img [ src "assets/ixion-logo.png", alt "ixion", width 126, height 42 ] [] ]
                , nav [ attribute "aria-label" "Основная навигация" ]
                    [ a [ href docsUrl ] [ text "Документация" ]
                    , a [ href specUrl ] [ text "Спецификация" ]
                    , a [ href repo, class "github-link" ] [ text "GitHub ↗" ]
                    ]
                , button [ type_ "button", class "theme-switch", attribute "role" "switch", attribute "aria-label" "Тёмная тема", attribute "aria-checked" "false", hidden True ] []
                ]
            ]
        , main_ [ id "main", class "hero" ]
            [ div [ class "wrap" ]
                [ h1 [] [ text "Ixion" ]
                , p [ class "hero-description" ] [ text "Статически типизированный язык для JVM с алгебраическими типами, сопоставлением с образцом и неизменяемыми данными." ]
                ]
            ]
        ]
