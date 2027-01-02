use tauri::Manager;
mod artist;
mod rt;
mod auction;
mod auction_desk;
mod ai;
mod ravi_voice;
mod ravi_tts;
mod ravi_voice_pack;
mod ravi_agent;
mod ravi_companion;
mod ravi_lifecycle;
mod companion_layout;
// 미니 창(애플 뮤직 미니 플레이어처럼) — 읽기 전용. 창·문지기(mini) · 판단(mini_feed) · 지켜보기(mini_watch).
mod mini;
mod mini_feed;
mod mini_watch;
// 표시 방식(큰 창·작은 창·칩·메뉴바만) + 대기화면 — docs/design/window-modes.md
mod display_mode;
// 지갑 잠금(대기화면 진입 즉시·매장용 읽기 전용) — docs/design/lock-and-dark.md
mod app_lock;
mod ai_budget;
mod ai_endpoint;
mod companion;
mod auto;
mod boot;
mod awake;
mod nodever;
mod noncustody;
mod wording;
mod prep;
mod resources;
mod setupflow;
mod quiet;
mod helping;
mod backup;
mod backup_find;
mod backup_storage;
mod classes;
mod conf;
mod door;
mod dropbox;
mod drop_publish;
mod peers;
mod asset_keep;
mod asset_verify;
mod sample;
mod recover;
mod electrum;
mod moving;
mod trust;
mod publicbook;
mod chain_info;
mod chain_store;
mod chain_sales;
mod chain_backup;
mod pos_pay;
mod health;
mod ipfs;
mod ipfsconf;
mod miner_kit;
mod mining;
mod msg;
mod pass;
mod member_privacy;
mod place;
// 「내 가게를 지도에 올리기」 — 이름표·영업 중 신호(폰 지도 형식 정본: ravenvault docs/MERCHANT-EVENT-FORMAT.md).
mod map;
mod map_format;
mod price;
mod refund;
mod issue;
mod market;
mod market_chart;
mod market_listing;
mod used_listing;
// 시험 기능이 출시 빌드에 섞이면 여기서 멈춘다(가짜 사슬 예외·시험 릴레이·시험 파일 주소가 함께 켜지기 때문).
#[cfg(all(feature = "regtest-harness", not(debug_assertions)))]
compile_error!("regtest-harness 는 시험 빌드에서만 켭니다. 출시 빌드에는 넣지 않습니다.");
/// regtest(가짜 사슬) 통합 시험 전용 입구. 기본 빌드에는 없다 — `tests/market_regtest.rs`.
#[cfg(feature = "regtest-harness")]
#[doc(hidden)]
pub mod regtest_harness;
mod issue_unknown;
mod cert_assets;
mod create;
mod create_history;
mod certificate;
mod ledger;
mod issue2;
mod raven;
mod report;
mod report_log;
mod roles;
mod send;
mod setup;
mod addrbook;
// 「이 주소가 내 것인가」·내 주인 표가 있는 주소·발행 때 주인 표를 제자리로(0.4.6).
mod whose;
// 0.4.8-B 지갑 「받기」(안 받은 주소 다시 쓰기·QR 저장)와 보내기 확인의 수수료 한 줄.
mod receive;
mod sendfee;
mod rewards;
mod stock;
mod booking;
mod groupbuy;
mod groupbuy_pub;
mod order_desk;
mod shop_chat;
mod trade;
mod walletx;
mod wiring;
mod knowledge;
mod nostrpub;
mod app_folder;
mod app_dir_move;
mod pairing;
mod paths;
mod swap;
mod sweep;
mod identity;
mod talk;
mod talk_social;
mod talk_media; // 11-13 링크 미리보기(우리 사이트만) · 방 사진 · 내 사진 이름표
mod talk_fast;
mod talk_dm;
mod talk_chat; // 01-01 대화 속 사진·공감·약속 서명·친구 초대장
mod talk_push;
#[cfg(test)]
mod talk_bench;
mod badges;
// 팬클럽 — 자산(1집·2집·싱글)마다 있는 방을 묶어 보고, 여러 방에 한 번에 공지한다.
// 방을 잠그는 일 자체는 talk.rs 가 이미 한다. 여기는 그것을 **자산 기준으로**
// 묶는 껍데기다.
mod fanclub;
mod autostart;
mod mode;
mod reindex;
mod reindex_run;
mod node_boot;
mod tunnel;
mod tailscale;
mod vending;
mod remote_sales;
mod sales_account;
mod money_places;
mod sales_sweep;
mod btc;
mod pay_qr;
mod usage_ping;
mod wallet_link;
mod update_policy;
mod pe_version;
mod secure_update;
mod wallet;
mod server;
mod services;
mod shop;
mod shopkey;
mod shop_room;
mod storesign;
mod shopmove;
mod lan_proof;
mod lan_cert;
mod lan_seal;
mod lan_store;
mod lan_handler;
mod lan_mount;
mod lan_issue;
mod lan_keys;
mod lan_pair;
mod lan_rotate;
#[cfg(test)]
mod lan_testkit;
mod shopseal;
mod devfee;
mod payout_guard;
mod ticket;
mod relay;
mod relay_pool;
mod my_drawer;
mod my_photos;
mod talk_private;
mod upload;
mod spec;
mod lockbox;
mod lockkey;
/// 12-05 자고 있어도 팔기 — 판매 창구 저장·문·폰 알림 다리(판정·열쇠 글은 화면 TS).
mod auto_deliver;
mod auto_deliver_door;
mod listen_door;
mod keepers;
mod seed;
mod own_mirror;
mod ports;
mod test_profile;
mod walletfile;
// 0.9.0 — 끌어다 놓은 백업(.pxlock·.rvwallet)에서 되살리기. 기존 복원 함수만 부른다.
mod restore_drop;
mod rehearse;
// 0.4.9 — 복구 단어(12단어)로 지갑 되살리기. 검사·주소(words) · 흐름(words_restore).
mod words;
mod words_restore;
mod wallet_move;
mod wallet_origin;
// 11-08 — 노드 지킴이: 하루 한 번 확인 서버가 이 노드에서 블록 하나를 받아 본다(켠 사람만).
mod node_keeper;
// 11-08 — 릴레이 나누기: 레이븐볼트 데스크탑끼리 서로 릴레이가 된다(켠 사람만). 규약 docs/RELAY-SHARE.md.
mod relay_share;
mod outside;
mod post_office;
mod post_core;
mod post_bridge;
// 11-30 라비+ 바로 결제 — 견적·확인만(돈은 화면이 기존 보내기로). 서버 ravi-plus 계약을 그대로 따른다.
mod ravi_plus;
mod post_wraps;
mod talk_live;
mod relay_keeper;
mod text_zoom;
mod talk_notify;
// 11-12 장터 「바로 해 보는 게임」(오락실) — 목록 바이트·시작 파일 확인·한 판 결제(sendmany 한 거래).
mod arcade;
mod maju;
// 11-13 「게임 올리기」 — 고른 폴더만 살펴보고 붙잡는다(화면이 경로를 못 준다).
// 12-17 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1) — 값표 · 사기 · 가졌나.
mod arcade_items;
mod arcade_money;
mod arcade_upload;
mod arcade_preview;
mod arcade_guard;
mod arcade_listing;
mod arcade_phone;
mod mcp_local;
mod arcade_keep;
// 11-28 「서로 지켜 주기」 1단계 — HRW 3대 고르기·지킴이 알림·세기·물러서기·곡 파일.
mod keep_together;
mod arcade_gw;
// 12-07 폰 「잠근 곡을 내 데스크탑에 두기」(봉함 /api/admin/song-store).
mod song_store;
mod song_sell;
mod product_announce;
mod product_buy;
// 12-07 곡 받는 주소 「자동」 — 상품마다 이름표 주소 · 집 곡 주소 표를 서명해 올리기.
mod song_payto;
mod arcade_invoice;
// 11-28 판매자 상태판: 「지금 열려 있다」 신호(kind 31407) 5분마다.
mod seller_status;
mod ship_box;
mod single;
mod dm_relays;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 앱 자료 폴더 이전(PlayXRaven → RavenVault)은 다른 어떤 것보다 먼저 — 자식 프로세스를 켜기 전.
    // 12-06 시험 전용 실행은 기본 자료 폴더를 정하거나 옮기지 않는다(대표 앱 폴더 무접촉).
    if !crate::test_profile::on() { paths::init_early(); }
    // 12-22 두 번 켜지면 같은 물건을 두 번 보낼 수 있다 — 창과 자동 일보다 먼저.
    single::enter_or_exit();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // No updater IPC permissions: installation is only exposed via secure_update.
        .plugin(tauri_plugin_updater::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        // The owner token is minted once per run and lives only in memory.
        .manage(server::ServerState::default())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                display_mode::on_main_event(window.app_handle(), event);
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    ravi_lifecycle::request_close(window.app_handle());
                }
            }
        })
        .invoke_handler(|invoke| {
            if crate::test_profile::on() && !crate::test_profile::allowed(invoke.message.command()) {
                invoke.resolver.reject("시험 실행에서는 꺼 둔 기능이에요.");
                return true;
            }
            if !ravi_companion::command_allowed(invoke.message.webview_ref().label(), invoke.message.command()) {
                invoke.resolver.reject("라비 작은 창에서는 이 작업을 할 수 없어요.");
                return true;
            }
            // 🔴 미니 창은 읽기 전용 다섯 명령만(mini::MINI_COMMANDS). 보내기·잠금 풀기·복구 단어는 여기서 막힌다.
            if !mini::command_allowed(invoke.message.webview_ref().label(), invoke.message.command()) {
                invoke.resolver.reject("미니 창에서는 이 작업을 할 수 없어요. 큰 화면을 열어 주세요.");
                return true;
            }
            // 🔴 대기화면은 읽기 전용 두 명령만(display_mode::STANDBY_COMMANDS).
            if !display_mode::command_allowed(invoke.message.webview_ref().label(), invoke.message.command()) {
                invoke.resolver.reject("대기화면에서는 이 작업을 할 수 없어요.");
                return true;
            }
            // 🔴 지갑이 잠겨 있으면(대기화면 진입·매장용 읽기 전용) 허용 목록 밖 명령은 전부 거부 —
            //    보내기·서명·복구 단어·백업 내보내기·열쇠. 단일 진실은 app_lock(메모리 + app-lock.json).
            if !app_lock::command_allowed(invoke.message.command()) {
                invoke.resolver.reject("지갑이 잠겨 있어요. 잠금을 푼 뒤 다시 해 주세요.");
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            ravi_lifecycle::ravi_lifecycle_status,
            ravi_lifecycle::ravi_take_close_request,
            ravi_lifecycle::ravi_prepare_quit,
            ravi_lifecycle::ravi_finish_quit,
            ravi_lifecycle::ravi_cancel_quit,
            ravi_lifecycle::ravi_hide_main,
            ravi_companion::companion_settings,
            ravi_companion::companion_save,
            ravi_companion::companion_open_main,
            ravi_companion::companion_show,
            ravi_companion::companion_bubble,
            text_zoom::set_text_zoom,
            talk_notify::talk_os_notify,
            ravi_companion::companion_sample,
            ravi_companion::companion_move,
            ravi_companion::companion_signal,
            ravi_companion::companion_click,
            ravi_companion::companion_dismiss,
            ravi_companion::companion_hold,
            mini::mini_state,
            mini::mini_set,
            mini::mini_show,
            mini::mini_open_main,
            mini::mini_seen,
            display_mode::display_mode_get,
            display_mode::display_mode_set,
            display_mode::standby_open,
            display_mode::standby_state,
            display_mode::standby_exit,
            app_lock::app_lock_state,
            app_lock::app_unlock,
            app_lock::app_lock_now,
            pairing::pairing_state,
            pairing::pairing_show_qr,
            pairing::pairing_cancel_qr,
            pairing::pairing_approve,
            pairing::pairing_reject,
            pairing::pairing_unpair,
            pairing::pairing_request_open,
            pairing::pairing_request_done,
            pairing::pairing_request_decline,
            pairing::pairing_set_public_backup,
            pairing::pairing_waiting,
            raven::quick::node_status,
            raven::node_reachability,
            raven::network_state,
            raven::list_assets,
            raven::new_address,
            raven::quick::wallet_balance,
            raven::recent_transactions,
            raven::wallet_since,
            raven::received_by_address,
            raven::quick::wallet_lock_state,
            ipfs::ipfs_status,
            ipfs::check_alive,
            ipfs::pin_add,
            ipfs::pin_remove,
            ipfs::pin_list,
            ipfs::repo_size,
            ipfs::ipfs_set_storage_max,
            ipfs::content_kind,
            ipfs::read_metadata,
            ipfs::open_external,
            issue::validate_name,
            issue::name_taken,
            issue::issue_asset,
            create::create_status,
            create::create_names_taken,
            create::create_issue,
            create::create_tx_state,
            create::create_dropped_fingerprint,
            create_history::create_fingerprints,
            create_history::create_history_begin,
            create_history::create_history_details,
            create_history::create_history_list,
            create_history::create_history_get,
            create_history::create_history_forget,
            create_history::create_history_restart,
            create_history::create_resolve,
            create_history::create_unresolved,
            issue_unknown::issue_unknown_mark,
            issue_unknown::issue_unknown_clear,
            issue_unknown::issue_unknown_check,
            create_history::create_resolve_not_sent,
            certificate::create_print,
            certificate::create_print_many,
            certificate::certificate_file_save,
            certificate::certificate_sample_open,
            certificate::create_certificate_preview,
            cert_assets::certificate_font_css,
            cert_assets::certificate_marks,
            cert_assets::certificate_mark_save,
            cert_assets::certificate_mark_clear,
            cert_assets::create_photos_save,
            cert_assets::create_dropped_read,
            cert_assets::create_dropped_read_in,
            issue2::asset_kinds,
            issue2::reissue,
            issue2::issue_many_unique,
            issue2::issue_qualifier,
            issue2::tag_address,
            issue2::issue_restricted,
            issue2::addresses_with_tag,
            issue2::address_restrictions,
            issue2::freeze,
            issue2::unfreeze,
            issue2::untag_address,
            issue2::tags_for_address,
            issue2::can_receive,
            send::check_address,
            send::address_history,
            send::preview_send,
            send::send_asset,
            send::transfer_ownership,
            send::send_rvn,
            send::send_ack,
            arcade::arcade_catalog_sources,
            arcade::arcade_entry_reachable,
            arcade_items::arcade_items_table,
            arcade_items::arcade_item_owned,
            arcade_items::arcade_quote,
            arcade_items::arcade_pay,
            arcade_items::arcade_give,
            arcade_items::arcade_sent,
            arcade_items::arcade_ack,
            arcade_items::arcade_set_aside,
            maju::maju_call,
            maju::maju_pay,
            maju::maju_ack,
            arcade_listing::arcade_listing_pubkey,
            arcade_phone::arcade_phone_jobs,
            arcade_phone::arcade_phone_take,
            arcade_phone::arcade_phone_report,
            arcade_phone::arcade_mcp_drafts,
            arcade_phone::arcade_mcp_reject,
            mcp_local::mcp_local_state,
            mcp_local::mcp_local_set,
            mcp_local::mcp_local_open_inbox,
            arcade_listing::arcade_listing_publish,
            arcade_keep::arcade_mine_round,
            arcade_keep::arcade_mine_state,
            arcade_keep::arcade_share_get,
            arcade_keep::arcade_share_set,
            arcade_keep::arcade_share_sources,
            arcade_keep::arcade_share_apply,
            arcade_upload::arcade_pick_folder,
            arcade_upload::arcade_pin_folder,
            arcade_upload::arcade_picked_write,
            arcade_upload::arcade_picked_items,
            arcade_upload::arcade_preview_open,
            upload::ipfs_add_file,
            upload::ipfs_add_bundle,
            upload::build_metadata,
            shop::list_shops,
            shop::shop_name_free,
            shop::shop_asset_name,
            shop::shop_history,
            shop::build_shop_profile,
            shop::build_menu,
            shop::counter_confirmations,
            shop::shop_load,
            shop::unsellable,
            shop::shop_save,
            shop::shop_open_now,
            shop::incoming_payments,
            shop::split_payment,
            spec::suggest_setup,
            upload::ipfs_keep_url,
            report::report_send,
            report::report_log_preview,
            report::report_flush,
            report::report_parked,
            rehearse::rehearse_start,
            rehearse::rehearse_stop,
            rehearse::rehearse_reset,
            rehearse::rehearse_fund,
            rehearse::rehearse_confirm,
            rehearse::rehearse_status,
            rehearse::rehearse_issue,
            addrbook::addr_book,
            whose::addr_whose,
            receive::receive_address,
            receive::receive_qr_save,
            sendfee::send_fee,
            ravi_plus::ravi_plus_state,
            ravi_plus::ravi_plus_quote,
            ravi_plus::ravi_plus_check,
            ravi_plus::ravi_plus_ready,
            whose::owner_tokens_where,
            whose::owner_pin_ready,
            addrbook::watch_add,
            addrbook::recv_qr,
            walletx::sign_message,
            walletx::verify_message,
            walletx::abandon_tx,
            walletx::tx_detail,
            walletx::fee_rate_set,
            walletx::fee_rate_get,
            walletx::keypool_fill,
            walletx::send_from,
            walletx::channels_mine,
            walletx::channel_leave,
            nostrpub::nostr_publish,
            shopkey::shop_pubkey,
            storesign::store_key_info,
            storesign::store_sign_doc,
            song_sell::song_sell_door,
            song_sell::song_sell_store,
            song_sell::song_sell_register,
            song_sell::song_sell_publish,
            song_sell::song_sell_readback,
            song_sell::song_sell_unregister,
            product_announce::product_announce_me,
            product_announce::product_announce_publish,
            product_announce::product_announce_list,
            product_announce::product_announce_mine,
            product_announce::product_announce_products,
            product_announce::product_announce_doc,
            product_buy::product_buy_prepare,
            product_buy::product_buy_cancel,
            product_buy::product_buy_sign,
            product_buy::product_buy_send,
            product_buy::product_buy_ledger,
            product_buy::product_buy_resend,
            product_buy::product_buy_confirmations,
            product_buy::product_buy_kept_doc,
            product_buy::product_buy_done,
            product_buy::product_orders_read,
            product_buy::product_order_put,
            product_buy::product_order_sign,
            product_buy::product_order_drop,
            product_buy::product_order_claim,
            product_buy::product_file_held,
            product_buy::product_key_probe,
            product_buy::product_door_query,
            product_buy::product_door_publish,
            product_buy::product_file_probe,
            product_buy::product_file_keep,
            product_buy::product_file_get,
            product_buy::product_file_read,
            product_buy::product_public_file,
            chain_store::chain_store_issue,
            chain_store::chain_store_join,
            chain_store::chain_store_status,
            chain_store::chain_store_list,
            chain_store::chain_store_revoke,
            chain_store::chain_store_bundle_save,
            chain_store::chain_store_bundle_read,
            chain_sales::chain_sales_status,
            chain_sales::chain_sales_head_set,
            chain_sales::chain_sales_push_now,
            chain_sales::chain_sales_totals,
            chain_sales::chain_sales_prepare,
            chain_sales::chain_sales_pull_log,
            chain_backup::chain_backup_set,
            chain_backup::chain_backup_held_save,
            chain_backup::chain_backup_preview,
            chain_backup::chain_backup_restore,
            pos_pay::pos_record,
            pos_pay::pos_void,
            pos_pay::pos_day,
            pos_pay::pos_status,
            pos_pay::pos_biz_save,
            lan_mount::lan_sync_status,
            lan_mount::lan_store_set,
            lan_mount::lan_revocation_update,
            lan_mount::lan_pair_offer,
            lan_mount::lan_pair_pending,
            lan_mount::lan_pair_approve,
            lan_mount::lan_device_disconnect,
            devfee::fee_owed,
            ticket::ticket_find,
            ticket::ticket_use,
            ticket::ticket_list,
            ticket::ticket_to_member,
            member_privacy::member_privacy_get,
            member_privacy::member_privacy_state,
            member_privacy::member_privacy_set,
            member_privacy::member_groups_get,
            member_privacy::member_groups_set,
            pass::member_groups_assign,
            relay::relay_status,
            my_drawer::my_notes,
            my_drawer::my_drawer_save,
            my_photos::my_photos_status,
            my_photos::my_photo_local,
            my_photos::my_photos_open_folder,
            talk_private::talk_private_load,
            talk_private::talk_private_photo,
            talk_private::talk_circle,
            talk_private::talk_circle_set,
            talk_private::talk_private_post,
            talk_private::talk_private_delete,
            devfee::fee_pay,
            shopkey::shop_announce,
            shopkey::shop_refresh,
            stock::stock_left,
            booking::booking_slots,
            booking::booking_list,
            groupbuy::gb_overview,
            groupbuy_pub::gb_thumb_need,
            groupbuy_pub::gb_thumb_set,
            groupbuy_pub::gb_thumb_src,
            shop_chat::shop_chat_items,
            shop_chat::shop_chat_send_item,
            groupbuy::gb_window_set,
            groupbuy::gb_wait_cancel,
            groupbuy::gb_refund_mark,
            groupbuy::gb_ship_set,
            order_desk::od_list,
            order_desk::od_ship,
            order_desk::od_ship_many,
            ship_box::ship_box_open,
            ship_box::ship_box_close,
            order_desk::od_answer,
            order_desk::od_ask_delete,
            order_desk::od_ask_clear,
            order_desk::od_close,
            server::order_accept,
            booking::booking_cancel,
            trade::trade_list,
            trade::trade_get,
            rewards::reward_ready,
            rewards::reward_now,
            rewards::reward_request,
            rewards::reward_requests,
            rewards::reward_cancel,
            rewards::reward_snapshot,
            rewards::reward_distribute,
            rewards::reward_status,
            addrbook::addr_new,
            song_payto::work_pay_address,
            song_payto::home_song_payto_state,
            song_payto::home_song_payto_publish,
            addrbook::addr_label,
            shop::theme_read,
            shop::theme_save,
            shop::fee_read,
            shop::pay_order,
            shop::broadcast_message,
            ai::save_api_key,
            ai::save_device_api_key,
            ai::move_api_key_to_keychain,
            ai::delete_api_key,
            ai::api_key_status,
            ai::ai_check_connection,
            ai::ai_order_read,
            ai::ai_debate,
            ai::ai_ask_owner,
            ai::ai_order_save,
            ai::ai_fill,
            ai::ai_read_image,
            ai::ai_answer,
            ai::ai_answer_any,
            ravi_agent::ravi_agent_chat,
            ravi_agent::ravi_consent,
            ravi_agent::ravi_consent_save,
            ravi_agent::ravi_audit,
            ravi_agent::ravi_tool_registry,
            ravi_agent::ravi_tool,
            ravi_agent::ravi_today,
            ravi_agent::ravi_greeting,
            ravi_agent::talk_ravi_reply,
            ravi_agent::ravi_public_address,
            chain_info::chain_overview,
            chain_info::chain_security,
            ravi_voice::voice_open_microphone_settings,
            ravi_voice::voice_cancel,
            ravi_voice::voice_consent,
            ravi_voice::voice_set_consent,
            ravi_voice::voice_transcribe,
            ravi_tts::ravi_tts_status,
            ravi_tts::ravi_tts_read,
            ravi_voice_pack::ravi_voice_download,
            ravi_voice_pack::ravi_voice_cancel,
            ravi_voice_pack::ravi_voice_remove,
            ravi_voice_pack::ravi_voice_pack_status,
            ai::ai_chat,
            ai::ai_promo,
            ai::save_custom_provider,
            ai::model_settings,
            ai::ai_models_refresh,
            ai::ai_image,
            ai::image_save,
            ai::save_model,
            wallet::encryption_state,
            wallet::encrypt_wallet,
            wallet::change_passphrase,
            wallet::unlock_for,
            sales_account::sales_account_reveal,
            sales_account::sales_account_balance,
            money_places::money_places_read,
            money_places::money_places_save,
            money_places::money_places_clear,
            money_places::money_places_balance,
            money_places::payout_set,
            sales_sweep::sales_sweep_preview,
            sales_sweep::sales_sweep_send,
            btc::btc_status,
            btc::btc_account_reveal,
            btc::btc_http,
            btc::btc_send,
            btc::btc_pay_order,
            pay_qr::pay_qr_rvn,
            pay_qr::pay_qr_rvn_receipts,
            pay_qr::pay_qr_rvn_check,
            pay_qr::pay_qr_rvn_fee_estimate,
            pay_qr::pay_qr_rvn_tx_fee,
            pay_qr::pay_qr_mine,
            btc::btc_pay_resolve,
            usage_ping::usage_ping,
            auction_desk::auction_me,
            auction_desk::auction_open,
            auction_desk::auction_list,
            auction_desk::auction_publish,
            auction_desk::auction_chain,
            auction_desk::auction_sign,
            auction_desk::auction_offer,
            auction_desk::auction_pay,
            auction_desk::auction_lot,
            auction_desk::auction_fund,
            auction_desk::auction_hold,
            wallet_link::wallet_link_offer,
            wallet_link::wallet_link_offer_again,
            wallet_link::wallet_link_cancel,
            wallet_link::wallet_link_confirm,
            wallet_link::wallet_link_list,
            wallet_link::wallet_link_inbox,
            wallet_link::wallet_link_review,
            wallet_link::wallet_link_approve,
            wallet_link::wallet_link_refuse,
            wallet_link::wallet_link_revoke,
            wallet_link::wallet_link_set_limit,
            wallet_link::wallet_link_set_sell,
            wallet_link::wallet_link_sell_continue,
            wallet_link::wallet_link_sell_refuse,
            wallet_link::wallet_link_sell_cancel,
            wallet::lock_wallet,
            vending::sellable_assets,
            vending::pending_sales,
            secure_update::check_update,
            secure_update::install_update,
            vending::fulfil_sale,
            remote_sales::deliver_remote_sale,
            remote_sales::retry_remote_completions,
            auto::auto_fulfil,
            auto::auto_usage,
            auto::auto_enable,
            auto::auto_disable,
            auto::auto_deliver_web,
            auto::exposure,
            auto::owner_tokens,
            auto::confirmation_policy,
            auto::rebuild_delivered,
            msg::my_channels,
            msg::broadcast,
            msg::inbox,
            msg::subscribe,
            msg::pubsub_ready,
            msg::pubsub_send,
            pass::today_ymd,
            pass::member_number,
            pass::member_save,
            pass::member_save_precheck,
            pass::list_members,
            pass::check_in_lookup,
            pass::check_in,
            door::door_list,
            door::door_save,
            door::door_remove,
            door::door_probe,
            door::door_open,
            door::door_log,
            door::open_for_member,
            pass::set_frozen,
            pass::extend,
            pass::add_months,
            pass::period_end,
            pass::add_visits,
            pass::rebuild_members,
            pass::unclaimed_numbers,
            pass::remove_member,
            pass::member_memo_add,
            pass::member_memo_delete,
            refund::refund,
            refund::refund_payer,
            moving::move_offer,
            moving::move_cancel,
            moving::move_fetch,
            refund::staff_refund,
            ledger::ledger_range,
            ledger::ledger_csv,
            ledger::ledger_export,
            ledger::ledger_pending,
            ledger::ledger_sweep,
            refund::staff_refund_limits,
            refund::foreign_spends,
            refund::note_our_tx,
            backup::backup_survey,
            backup::backup_now,
            backup::backup_auto,
            backup::backup_zip,
            backup::usb_lock_read,
            backup::usb_lock_set,
            lockbox::cloud_key_show,
            lockkey::lock_secret_put,
            lockkey::lock_secret_get,
            lockkey::lock_key_export,
            lockkey::received_file_save,
            lockkey::received_file_reveal,
            lockkey::lock_key_import,
            lockkey::lock_tx_info,
            auto_deliver::auto_deliver_state,
            auto_deliver::auto_deliver_set,
            auto_deliver::auto_deliver_store,
            auto_deliver::auto_deliver_inbox_add,
            auto_deliver::auto_deliver_inbox_drop,
            auto_deliver::auto_deliver_note,
            auto_deliver::auto_deliver_notify,
            auto_deliver::auto_deliver_serve,
            listen_door::listen_state,
            listen_door::listen_set,
            listen_door::listen_inbox_drop,
            listen_door::listen_status_publish,
            keepers::keeper_state,
            own_mirror::own_mirror_setup,
            own_mirror::own_mirror_settings_set,
            own_mirror::own_mirror_state,
            own_mirror::own_mirror_tick,
            own_mirror::own_mirror_restore,
            keepers::keeper_settings_set,
            seed::seed_state,
            seed::seed_settings_set,
            seed::seed_keep,
            seed::seed_seller_open,
            seller_status::seller_status_local,
            keepers::keeper_designation_publish,
            lockkey::lock_cid_range,
            lockbox::backup_pass_set,
            lockbox::backup_pass_state,
            lockbox::cloud_unlock,
            walletfile::wallet_file_status,
            walletfile::wallet_export,
            walletfile::wallet_import_prepare,
            walletfile::wallet_import_apply,
            walletfile::wallet_import_cancel,
            walletfile::key_sheet_print,
            walletfile::wallet_core_export,
            restore_drop::restore_drop_inspect,
            restore_drop::restore_drop_open,
            restore_drop::restore_drop_apply,
            restore_drop::restore_drop_cancel,
            backup::external_drives,
            backup::cloud_folders,
            sample::sample_check,
            sample::sample_fill,
            sample::sample_clear,
            peers::peer_list,
            peers::peer_add,
            peers::peer_remove,
            peers::pin_my_assets,
            peers::cid_alive,
            artist::artist_pubkey,
            artist::artist_check,
            artist::artist_profile_get,
            artist::artist_profile_set,
            peers::peer_help,
            asset_keep::asset_keep_state,
            asset_keep::asset_keep_set,
            asset_keep::asset_keep_auto_mine,
            asset_keep::asset_keep_reset,
            asset_verify::asset_verify,
            asset_verify::asset_verify_file,
            asset_verify::asset_creator,
            recover::node_identity,
            recover::node_rename,
            recover::restore_survey,
            recover::restore_apply,
            words_restore::words_restore_preflight,
            words_restore::words_restore_check,
            words_restore::words_restore_start,
            words_restore::words_restore_status,
            wallet_origin::wallet_origin,
            words_restore::words_restore_rescan,
            words_restore::words_restore_abort,
            words_restore::words_restore_undo,
            words_restore::words_restore_close,
            wallet_move::wallet_move_status,
            wallet_move::wallet_move_begin,
            wallet_move::wallet_move_words,
            wallet_move::wallet_move_preview,
            wallet_move::wallet_move_run,
            wallet_move::wallet_move_btc_go,
            wallet_move::wallet_move_verify,
            wallet_move::wallet_move_dust_ok,
            wallet_move::wallet_move_switch,
            wallet_move::wallet_move_purge,
            wallet_move::wallet_move_cancel,
            recover::recovery_card,
            recover::recovery_card_print,
            recover::phone_lost_plan,
            recover::backup_folders,
            backup::exclusive_check,
            backup::address_pool,
            backup::reveal_seed,
            mining::mining_reality,
            mining::mining_address,
            mining::mining_income,
            mining::miner_command,
            mining::mining_status,
            mining::miner_plan,
            mining::miner_start,
            mining::miner_stop,
            mining::miner_running,
            mining::gpu_presets,
            mining::known_pools,
            mining::power_curve,
            mining::detect_gpu,
            mining::mac_miners,
            electrum::electrum_status,
            electrum::wallet_view,
            electrum::chain_address,
            electrum::wallet_send_signed,
            electrum::address_assets,
            electrum::holds_asset,
            ipfsconf::ipfs_options,
            ipfsconf::ipfs_config_read,
            ipfsconf::ipfs_config_write,
            ipfsconf::ipfs_apply_profile,
            ipfsconf::chain_ipfs_link,
            classes::session_save,
            classes::session_list,
            classes::session_book,
            classes::session_cancel,
            classes::session_remove,
            services::services_status,
            services::services_start,
            services::services_stop,
            services::open_shop,
            setup::inspect_machine,
            setup::recommend_setup,
            setup::recommend_setup_for,
            setup::disk_now,
            setup::apply_setup,
            conf::conf_options,
            conf::conf_templates,
            conf::conf_read,
            conf::conf_write,
            conf::dbcache_suggest,
            conf::dbcache_boost,
            conf::dbcache_restore,
            paths::datadir_status,
            paths::datadir_set,
            health::default_paths,
            health::autostart_status,
            health::autostart_enable,
            health::autostart_disable,
            health::service_health,
            health::money_status,
            send::move_owner_token,
            place::parse_coords,
            place::distance_m,
            place::directions_links,
            map::map_load,
            map::map_check,
            map::map_publish,
            map::map_unpublish,
            map::map_status,
            map::map_presence_now,
            price::rvn_rate,
            price::quote_price,
            boot::boot_report,
            boot::boot_first_state,
            boot::boot_first_go,
            upload::ipfs_add_dropped,
            drop_publish::creator_dropped_list,
            drop_publish::creator_dropped_read,
            drop_publish::creator_cid_read,
            market::market_list_assets,
            market::market_chain_tip,
            market::market_http_get,
            market::market_purchase_prepare,
            market::market_purchase_send,
            market::market_purchase_cancel,
            shopkey::shopkey_origin,
            shopmove::shop_key_move_plan,
            shopmove::shop_key_move,
            // 🔴 12단어 하나에서 나오는 한 사람 — 경로표는 `identity.rs`.
            identity::identity_paths,
            identity::identity_status,
            identity::identity_adopt_person_key,
            identity::identity_restore_legacy_key,
            node_keeper::node_keeper_settings_get,
            node_keeper::node_keeper_settings_set,
            node_keeper::node_keeper_check,
            node_keeper::node_keeper_awards,
            node_keeper::node_keeper_allow_inbound,
            relay_share::relay_share_get,
            relay_share::relay_share_set,
            relay_share::relay_share_add,
            relay_share::relay_share_remove,
            relay_share::relay_share_set_own,
            post_office::post_office_get,
            post_office::post_office_set,
            post_office::post_office_set_role,
            talk_live::talk_live_status,
            relay_keeper::relay_keeper_get,
            relay_keeper::relay_keeper_check,
            relay_keeper::relay_keeper_awards,
            relay_keeper::keeper_cert_link,
            talk::talk_me,
            talk::talk_post,
            // 사진 보내기. 사진·영수증·「이거요」를 못 보내면 대화방이 빈 방이 된다.
            talk::talk_photo_post,
            talk::talk_read,
            talk::talk_rooms,
            talk::talk_room_rebroadcast,
            talk::talk_room_delete,
            talk::talk_replies,
            talk::talk_translate,
            talk::talk_make_room,
            // 방 이름·설명 고치기(NIP-28 kind 41) — 방을 만든 이야기 열쇠로만 서명한다.
            talk::talk_room_meta_set,
            talk::talk_my_assets,
            talk::talk_delete_request,
            talk::talk_profile_set,
            talk_media::talk_unfurl,
            talk_media::talk_blossom_upload,
            talk::talk_profiles,
            badges::talk_badges,
            talk::talk_rvn_link,
            talk::talk_my_rvn,
            talk::talk_bookmarks,
            talk::talk_bookmark_set,
            talk::talk_follows,
            talk::talk_follow_set,
            talk_social::talk_feed,
            talk_fast::talk_view,
            talk_fast::talk_warm,
            talk_dm::talk_dm_threads,
            talk_dm::talk_dm_read,
            talk_dm::talk_dm_send,
            talk_dm::talk_dm_peers,
            talk_dm::talk_dm_group_key,
            talk_chat::talk_dropped_photo,
            talk_chat::talk_dm_photo_send,
            talk_chat::talk_dm_photo,
            talk_chat::talk_dm_react,
            talk_chat::talk_promise_sign,
            talk_chat::talk_friend_invite,
            talk_chat::talk_friend_mine,
            talk_dm::shop_dm_threads,
            talk_dm::shop_dm_read,
            talk_dm::shop_dm_send,
            shop_room::shop_room_get,
            shop_room::shop_room_create,
            shop_room::shop_notice_post,
            shop_room::shop_notice_products,
            shop_room::shop_notice_check_link,
            talk_push::talk_push_get,
            talk_push::talk_push_set,
            talk_social::talk_notices,
            talk_social::talk_tag_notes,
            talk_social::talk_search,
            talk_social::talk_nip05_check,
            talk_social::talk_notes_by_id,
            talk_social::talk_export,
            talk::recovery_status,
            // 팬클럽. 자산마다 방을 묶어 보고, 여러 방에 한 번에 공지하고,
            // 몇 분이 가지셨는지 **숫자만** 센다(주소는 안 돌려준다).
            fanclub::fan_rooms,
            fanclub::fan_announce,
            fanclub::fan_holders,
            swap::swap_ready,
            swap::swap_make_lot,
            swap::swap_offer,
            swap::swap_check,
            swap::swap_take,
            // 0.9.17 릴레이 장터 — 맞교환 반쪽을 kind 30402 글로 올리고 읽는다. 사는 쪽은 체인을 믿는다.
            market_listing::market_publish_listing,
            market_listing::market_browse,
            market_listing::market_music_listings,
            market_chart::market_chart_address,
            market_chart::market_song_catalog,
            // 12-07 장터 「중고」 칸 — 폰·웹 지갑이 올린 중고 글을 읽기만 한다(서명·결제 없음).
            used_listing::used_browse,
            used_listing::used_photo,
            market_listing::market_my_listings,
            market_listing::market_cancel_listing,
            market_listing::swap_take_listing,
            market_listing::talk_my_posts,
            server::start_phone_server,
            server::phone_staff_link,
            server::publish_shop,
            reindex::reindex_window,
            reindex_run::reindex_state,
            reindex_run::reindex_arm,
            reindex_run::reindex_start,
            reindex_run::reindex_progress,
            reindex_run::sync_stalled,
            reindex_run::node_log_tail,
            reindex_run::chain_broken,
            node_boot::node_boot_progress,
            reindex_run::chain_heal,
            reindex_run::chain_heal_stalled,
            prep::pc_prepare,
            resources::start_disk_check,
            setupflow::shop_setup,
            nodever::node_version,
            mode::mode_get,
            mode::mode_set,
            awake::awake_status,
            helping::help_round,
            shop::shop_detect_asset,
            autostart::autostart_get,
            autostart::autostart_audit,
            autostart::autostart_tidy,
            autostart::autostart_set,
            tunnel::tunnel_status,
            tunnel::tunnel_install,
            tunnel::tunnel_start,
            tunnel::tunnel_stop,
            tunnel::public_base,
            tunnel::open_share,
            tunnel::share_targets,
            tailscale::tailscale_fixed_setup,
            tailscale::tailscale_funnel_off,
            tailscale::tailscale_open,
            server::qr_svg,
            companion::phone_transaction_review,
            companion::phone_transaction_send,
            server::rotate_role_token,
            server::logout_all_phones,
            server::remote_admin_get,
            server::remote_admin_set,
            server::shop_seal_state,
            server::shop_seal_block_set,
            server::table_qr_sheet,
            server::address_check,
            server::now_ip,
            server::all_local_ips,
            sweep::sweep_configure,
            sweep::sweep_read,
            sweep::sweep_run,
            sweep::sweep_hold,
            sweep::hours_save,
            sweep::is_open,
            sweep::set_manual,
            roles::role_catalogue,
            roles::role_limits,
            server::publish_offer,
            server::withdraw_offer,
            server::pending_claims,
            server::mark_sent,
            server::load_orders,
            server::order_states,
            server::set_order_state,
        ];
            handler(invoke)
        })
        .setup(|app| {
            // 12-06 시험 전용 실행(test-profile 기능 + RV_TEST_PROFILE)이면 좁은 시작만 — 노드·파일창고·지도·이야기·보안 저장소를 건드리지 않는다.
            #[cfg(feature = "test-profile")]
            if crate::test_profile::on() { return crate::test_profile::setup(app); }
            single::watch(app.handle().clone());
            // 0.9.0 — 지갑 파일 가져오기(.rvwallet 끌어다 놓기·메뉴)가 풀어 둔 임시 wallet.dat 를 켤 때 지운다.
            //    표(ticket)는 메모리에만 있어 껐다 켜면 어차피 못 쓴다. 강제 종료로 남은 평문 사본을 없앤다.
            //    (server.rs 는 폰·직원 HTTP 쪽이라 walletfile 을 부르지 않는다 — walletfile 시험 규칙.)
            let _ = walletfile::wallet_import_cancel();
            // 앱 자료 폴더를 이 사용자 전용으로 잠근다(다른 계정이 열쇠·장부를 못 읽게).
            app_folder::harden();
            if secure_update::initialize_policy(&app.package_info().version.to_string()).is_err() {
                eprintln!("최소 허용 버전 기록 실패: 업데이트 확인 및 설치 시 다시 검증합니다.");
            }
            ai::migrate_keys_on_start();
            tauri::async_runtime::spawn(member_privacy::run_cleanup());
            // 주문 결제 확인(1분) · 받는 곳 보관 기간(1시간) — 화면을 안 열어도 돈다.
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move { server::order_clock(&handle.state::<server::ServerState>()).await });
            }
            // 체인 POS ③ — 매장이면 10분마다 본점으로 매출 보내기, 본점이면 꺼짐 확인(한 끊김에 쪽지 한 통).
            tauri::async_runtime::spawn(chain_sales::run_loop());
            // 「만들기」 기록 정리 — 보관 기간 지난 받는 사람 이름, 7일 지난 인쇄 파일,
            // 기록에 없는 인쇄 파일, 쓰다 만 파일. 켤 때 한 번, 그 뒤 하루에 한 번.
            tauri::async_runtime::spawn(async {
                loop {
                    let _ = tauri::async_runtime::spawn_blocking(|| {
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0);
                        create_history::tidy(now)
                    })
                    .await;
                    tokio::time::sleep(std::time::Duration::from_secs(24 * 60 * 60)).await;
                }
            });
            // 🔴 「장사」면 이 컴퓨터가 잠들지 않게 붙잡는다. 노드를 앱에서
            //    떼어 놓는 것만으로는 부족하다 — 컴퓨터가 자면 노드도 멈추고,
            //    밤새 들어온 입금이 아침까지 확인되지 않는다.
            //    「돕기」인 사람의 노트북은 건드리지 않는다(배터리는 그 사람 것).
            awake::sync_with_mode();
            // 처음 블록을 받는 동안은 모드와 상관없이 깨워 둔다(0.9.37 · awake.rs).
            awake::start_first_sync_watch();
            // 지도에 올려 둔 가게면 켜자마자 「영업 중」 신호를 한 번, 그 뒤 5분마다(map.rs).
            map::start();
            node_keeper::start();
            relay_share::start();
            arcade_keep::start();
            // 11-28 판매자 상태판 — 내 게임을 내주는 동안 5분마다 「지금 영업 중」 신호(seller_status.rs).
            seller_status::start();
            // 12-05 자고 있어도 팔기 — 켜져 있으면 60초마다 화면을 깨워 결제 확인·열쇠 전달을 돌린다(auto_deliver.rs).
            if single::alone() { auto_deliver::start(app.handle().clone()); }
            // 12-06 라비+ 듣기 사본(기본 꺼짐): 켜져 있으면 듣기 요청 겉봉을 실시간으로 받는다(listen_door.rs) — 폰은 8초만 기다린다.
            listen_door::start(app.handle().clone());
            // 11-12 이야기를 카톡처럼: 켜자마자 기본 릴레이에 미리 붙어 둔다(relay_pool.rs). 안 쓰면 2분 뒤 저절로 닫힌다.
            tauri::async_runtime::spawn(async { nostrpub::warm_all() });
            // 11-12 알림 지킴이(기본 꺼짐 · 켠 컴퓨터만): 바깥 릴레이의 새 쪽지·방 글을 알림 서버에 곧바로 넘긴다.
            talk_push::start();
            // 11-23 제미나이 D1: 새 쪽지·방 글을 화면에 곧바로(talk_live.rs) — 화면의 묻기 바퀴는 끊겼을 때 대비로만.
            talk_live::start(app.handle().clone());
            // 01-02 가게 대화로 온 공동구매 참여에 답하고 배송 소식을 보낸다(shop_chat.rs) — 창을 닫아도 돈다.
            if single::alone() { shop_chat::start(app.handle().clone()); }
            relay_keeper::start();
            outside::setup(app.handle().clone());
            use tauri::Manager;
            ravi_companion::setup(app)?;
            mini::setup(app);
            app_lock::setup(app);
            walletfile::sweep_key_sheet();
            display_mode::setup(app);

            // 🔴 **화면보다 큰 창을 띄우지 않는다.**
            //
            //    대표님: "윈도우에서 화면 크기에 비례해서 자동으로 조정해 주는
            //    기능이 필요해. 화면이 다 안 보이더라고."
            //
            //    기본값이 1120×780 인데, 1366×768 노트북에 125% 배율이면 쓸 수
            //    있는 높이가 **약 614px** 다. 창이 화면보다 커지고 아래가 잘린다.
            //    잘린 자리에 표시등 다섯이 있어서, 사장은 노드가 켜졌는지조차
            //    볼 수 없었다.
            //
            //    ⚠️ 물리 크기를 그대로 쓰면 안 된다. 창 크기는 **논리 픽셀**이라
            //       배율로 나눠야 한다. 안 나누면 4K 에서는 멀쩡하고 배율 높은
            //       노트북에서만 틀리는, 찾기 어려운 종류의 버그가 된다.
            if let Some(w) = app.get_webview_window("main") {
                if let Ok(Some(mon)) = w.current_monitor() {
                    let sf = mon.scale_factor();
                    let m = mon.size().to_logical::<f64>(sf);
                    // 작업 표시줄과 창틀 몫을 남긴다. 화면에 딱 맞추면
                    // 아래 한 줄이 표시줄에 가린다.
                    let max_w = (m.width - 40.0).max(400.0);
                    let max_h = (m.height - 90.0).max(480.0);
                    if let Ok(cur) = w.inner_size() {
                        let c = cur.to_logical::<f64>(sf);
                        if c.width > max_w || c.height > max_h {
                            let _ = w.set_size(tauri::LogicalSize::new(
                                c.width.min(max_w),
                                c.height.min(max_h),
                            ));
                            let _ = w.center();
                        }
                    }
                }
            }

            // 창 JS가 늦게 뜨거나 안 떠도 손님·직원 화면은 열려 있어야 한다.
            // 계산대는 화면이 아니라 포트다.
            //
            // 🔴 「지갑」을 고른 컴퓨터(0.4.8)는 손님 서버를 알아서 안 연다.
            //    우체국 릴레이만 있는 작은 서버는 outside.rs 가 따로 켠다(01-02).
            //    쓰는 화면(손님 QR·쪽지)은 누를 때 스스로 연다. 다만 그 서버가 켤 때
            //    하던 **청소**(되돌리기가 풀어 놓은 지갑·열쇠 치우기)는 모드와
            //    상관없이 해야 한다 — 그래서 여기서 따로 부른다.
            if crate::mode::autostart_now().phone {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let state = handle.state::<server::ServerState>();
                    if let Err(e) = server::start_phone_server(state).await {
                        eprintln!("[phone] 자동 시작 실패: {e}");
                    }
                });
            } else {
                tauri::async_runtime::spawn_blocking(crate::recover::청소);
            }

            // 🔴 노드와 파일창고도 **묻지 않고 켠다.**
            //
            //    여태 이 둘은 「이 컴퓨터 → RVN 노드 → 지금 켜기」를 찾아
            //    들어가야만 켜졌다. 거기까지 가는 사장은 없다. 깔고 열면
            //    표시등 다섯 중 넷이 회색인 화면을 보게 되고, 그건 고장으로
            //    읽힌다.
            //
            //    ⚠️ 따로 떼어 돌린다. 여기서 기다리면 첫 화면이 그만큼
            //    늦어지고, 그게 「응답하지 않습니다」로 보인다.
            {
                tauri::async_runtime::spawn(async move {
                    // 🔴 0.4.9 — **완전히 새 컴퓨터**(지갑 파일도 장부도 없고 첫 질문도 아직)에서는
                    //    노드 첫 시작을 첫 질문 뒤로 미룬다. 켜자마자 켜면 몇 초 안에 무작위 지갑이
                    //    생기고, 「전에 쓰던 지갑이 있어요」를 고른 사람은 그것을 먼저 옆에 둬야 한다.
                    //    미루면 버릴 지갑이 아예 안 생기고 되살린 뒤 재검사가 0에 가깝다(설계서 10절 ④).
                    //    첫 질문에 답하면(모드를 고르면) 곧바로 예전처럼 켠다.
                    //    🔴 12-11 — 첫 질문 팝업은 10-06 에 없어졌다. 모드만 기다리면 영영 안 켜진다.
                    //    이제 첫 화면 「새 지갑 만들기」·지갑 파일이 생김(되살리기)·모드 고름 중 하나면
                    //    끝난다(boot::first_wait — 판단은 거기 한 곳).
                    while boot::first_wait_now() {
                        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    }
                    boot::mark_ran();
                    let r = boot::run().await;
                    boot::remember(r);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // 🔴 Dock 아이콘을 눌러도 창이 안 나왔다.
            //
            // X 를 누르면 끄지 않고 **감춘다**(가게는 계속 돌아야 하니까).
            // 그런데 감춘 창을 다시 부르는 길이 메뉴막대 아이콘 하나뿐이었다.
            // macOS 는 Dock 아이콘을 누르면 `Reopen` 을 보내는데 아무도 듣지
            // 않아서, 사장은 프로그램이 사라진 줄 알고 다시 실행하려 했다.
            //
            // ⚠️ `has_visible_windows` 가 참이면 이미 보이는 창이 있다는 뜻이라
            //    그때 또 부르면 남의 창을 앞으로 끌어온다.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                let _ = ravi_companion::open_main(_app);
                return;
            }
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event {
                api.prevent_exit();
                ravi_lifecycle::request_close(_app);
            }
            // 앱이 끝나면 채굴기도 끝난다. 이게 없으면 창을 닫은 뒤에도
            // 채굴기가 살아남아 전기를 계속 먹는데, 화면에는 아무것도 없어서
            // 사장은 자기 돈이 나가는 줄 모른다.
            if matches!(event, tauri::RunEvent::Exit) {
                crate::single::leaving();
                crate::mining::stop_on_exit();
                // 🔴 **우리가 켠 것은 우리가 끈다.**
                //
                //    대표님: "프로그램을 다 종료하면 ravend 가 남아 있는데,
                //    일반인은 이걸 모를 거야."
                //
                //    맞다. 작업관리자에 이름 모를 것이 21% 를 먹고 있으면
                //    보통 사람은 바이러스로 읽는다. 창을 닫는 것(X)은 여전히
                //    숨기기라 노드가 계속 돈다 — 밤새 입금을 받아야 하니까.
                //    하지만 **끝내기를 눌렀으면 끝나야 한다.**
                //
                //    ⚠️ 사장이 따로 켜 둔 레이븐 코어는 안 건드린다.
                //       `services_stop` 은 우리가 띄운 것만 안다.
                crate::services::stop_on_exit();
                // 🔴 **바깥 연결도 끊는다.** 여태 `tunnel_stop()` 은 종료 경로
                //    어디에서도 안 불렸다. 그래서 사장이 앱을 껐는데도
                //    cloudflared 가 남아 **가게 화면이 인터넷에 계속 열려**
                //    있었다. 다음에 앱을 켤 때에야 같은 포트를 문 것을 골라
                //    죽였다 — 그때까지는 문이 열린 채다.
                //
                //    ⚠️ 껐다고 믿는 사람에게 열린 문은 가장 나쁜 종류의 구멍이다.
                // 지도의 「영업 중」을 거둔다(3초까지만 시도 — 종료를 붙잡지 않는다).
                crate::map::stop_on_exit();
                // 판매자 상태판도 「closed」(3초까지만).
                crate::seller_status::stop_on_exit();
                crate::tunnel::stop_on_exit();
                // 승인을 기다리던 테일스케일 CLI 만 끝낸다. 퍼널 설정은 남는다 — 앱이 꺼지면
                // 8790 이 안 받으니 문은 닫힌 것과 같고, 다시 켜면 같은 주소로 바로 열린다.
                crate::tailscale::stop_on_exit();
            }
        });
}
