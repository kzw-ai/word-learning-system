#!/usr/bin/env python3
"""
用户数据隔离与权限控制模块
"""

import os
import re
import sqlite3
import time
from functools import wraps
from flask import g, request, jsonify

def get_auth_manager():
    """动态获取认证管理器"""
    try:
        from auth import AuthManager
        return AuthManager()
    except ImportError:
        return None


# 访客身份：前端首次访问时生成的随机 ID，随 cookie（或 X-Guest-Id 头）发送。
# 随机串本身就是凭证——足够长、猜不到，所以无法冒充别的访客。
GUEST_ID_PATTERN = re.compile(r'^guest_[A-Za-z0-9]{16,64}$')


class AuthBackendUnavailable(Exception):
    """请求带了登录凭证，但认证库这会儿查不了（如库被锁）。

    不能当成「没登录」：请求要是同时带着访客 ID，登录用户的作答会写进访客档案；
    App 收到 401 还会把用户退出登录。由 app_phase 的错误处理统一回 503，客户端稍后重试。
    """


# 网址里写 me 指「请求凭证是谁就是谁」。访客编号是凭证，写在网址里会进沿途的访问日志；
# 现在的网页和 App 都写 me，旧版 App（1.0.1、1.0.2）仍把编号写在网址里，照样能用
SELF = 'me'

# 刚删掉的访客和账号：编号 → 到什么时候为止不认（time.monotonic）。删除时还在路上、还在处理的请求（别的标签页刚发的、
# 超时重发的）晚一步写库，会把这个人又建出来。客户端的请求 20 秒超时，两分钟足够；只有一个工作进程，记在进程内存里就行。
# 过后不再拦：删除的响应丢了、客户端还在用原来编号的访客，这之后照常能学。
# 所有给这个人写库的地方，拿到写锁以后、提交之前都要再看一次 is_deleted_user：走 db.session 的统一在
# app_phase._refuse_deleted_user；自己开连接的（推荐记录、注册归并）各自看
DELETED_USER_SECONDS = 120
_deleted_users = {}


def block_deleted_user(user_id):
    """要删这个人了：从现在起不替他写库，访客的请求也不再认（开始删之前调，见 app_phase._delete_user）"""
    now = time.monotonic()
    for old in [key for key, until in list(_deleted_users.items()) if until <= now]:
        _deleted_users.pop(old, None)
    _deleted_users[user_id] = now + DELETED_USER_SECONDS


def unblock_deleted_user(user_id):
    """没删成：照常"""
    _deleted_users.pop(user_id, None)


def is_deleted_user(user_id):
    until = _deleted_users.get(user_id)
    return until is not None and time.monotonic() < until


def user_id_param_allowed():
    """是否允许把请求里的 user_id（URL / query / body）当作身份。

    只用于开发和测试（UserSwitcher 切换测试用户、pytest）。生产环境里打开它
    就等于任何人在请求里填别人的 user_id 即可读写对方数据，所以默认关闭，
    须显式设置环境变量 ALLOW_USER_ID_PARAM=1。
    """
    return os.environ.get('ALLOW_USER_ID_PARAM') == '1'


def get_guest_id():
    """请求携带的、格式合法的访客 ID；没有则为 None"""
    guest_id = request.headers.get('X-Guest-Id') or request.cookies.get('guest_id')
    if guest_id and GUEST_ID_PATTERN.match(guest_id) and not is_deleted_user(guest_id):
        return guest_id
    return None


def resolve_self(kwargs, current_user_id):
    """路由参数 user_id 是 me 时换成当前身份。对得上返回 True。

    客户端另用 X-User-Id 请求头说明这一页是替谁发的：别的标签页刚换了登录，凭证已经是另一个人的，
    网址里又看不出原来是谁，不核对就会把那个人的数据给了这一页。没带这个头的只按凭证
    """
    if kwargs.get('user_id') != SELF:
        return True
    expected = request.headers.get('X-User-Id')
    if expected and expected != current_user_id:
        return False
    kwargs['user_id'] = current_user_id
    return True


def _not_your_data():
    return jsonify({
        'success': False,
        'error': 'You can only access your own data',
        'code': 'PERMISSION_DENIED'
    }), 403


def get_current_user_from_request():
    """
    从请求中确定当前用户。按优先级：
    1. Session Token —— 已登录用户
    2. 请求里的 user_id —— 仅当 ALLOW_USER_ID_PARAM=1（开发/测试）
    3. 访客 ID —— 未登录访客

    Returns:
        tuple: (user_id, is_authenticated)。登录用户与访客的身份都由请求凭证
        证明，is_authenticated 为 True；只有开发模式下取自参数的身份为 False。
    """
    auth_manager = get_auth_manager()

    if auth_manager:
        # 请求头里明说自己是访客（X-Guest-Id）、又没带登录 token 的，不按 cookie 认人：登录 cookie 是
        # 整个浏览器共用的，可能是别的标签页刚登的账号，按它认人，访客页面的作答就写进了那个账号
        session_token = request.headers.get('X-Session-Token')
        if not session_token and not request.headers.get('X-Guest-Id'):
            session_token = request.cookies.get('session_token')
        if session_token:
            try:
                validation = auth_manager.validate_session(session_token)
            except sqlite3.OperationalError as e:
                if 'no such table' not in str(e):
                    raise AuthBackendUnavailable() from e
                # 认证表还没建：不可能有有效的登录，按未登录处理
                validation = {'valid': False}
            except sqlite3.Error as e:
                raise AuthBackendUnavailable() from e
            if validation['valid']:
                # 这个请求是登录账号发的（不是访客、不是开发期参数）：账号的档案注册时就建好，删号以后不能被自动重建
                g.session_user_id = validation['user_id']
                return validation['user_id'], True
            if request.headers.get('X-Session-Token'):
                # 页面明说自己登录着、凭证却已失效（过期、在别的设备上退出了）：下面会按访客认人，
                # 要求登录身份的写入接口据此回 401，不能把作答记到浏览器里的访客档案上
                g.rejected_session_token = True
    elif request.headers.get('X-Session-Token'):
        # 认证模块加载不了，带来的登录凭证验不了：同样不能让这类接口按访客认人（由它们回 503）
        g.session_token_unverifiable = True

    if user_id_param_allowed():
        # view_args 在无路由匹配时为 None
        view_args = request.view_args or {}
        if view_args.get('user_id', SELF) != SELF:
            return view_args['user_id'], False
        user_id = request.args.get('user_id')
        if user_id:
            return user_id, False
        body = request.get_json(silent=True)
        if isinstance(body, dict) and (body.get('user_id') or body.get('userId')):
            return body.get('user_id') or body.get('userId'), False

    guest_id = get_guest_id()
    if guest_id:
        # 写库时再核对一次它没被删掉（见 app_phase._refuse_deleted_user）
        g.guest_user_id = guest_id
        return guest_id, True

    return None, False


def require_authentication(allow_url_param=True, reject_stale_token=False):
    """
    装饰器：要求用户认证

    Args:
        allow_url_param: 是否允许URL参数认证（向后兼容）
        reject_stale_token: 请求头带着失效的登录凭证时回 401 SESSION_EXPIRED，不退回按访客认人。
            给不绑定学习会话、只认当前身份的写入接口用（辨析作答）
    """
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            user_id, is_authenticated = get_current_user_from_request()

            if reject_stale_token and g.get('session_token_unverifiable'):
                raise AuthBackendUnavailable()
            if reject_stale_token and g.get('rejected_session_token'):
                return jsonify({
                    'success': False,
                    'error': 'Your sign-in has expired. Please sign in again.',
                    'code': 'SESSION_EXPIRED'
                }), 401

            if not user_id:
                return jsonify({
                    'success': False,
                    'error': 'Sign-in or guest identity required',
                    'code': 'AUTHENTICATION_REQUIRED'
                }), 401
            
            # 如果不允许URL参数，必须通过Session认证
            if not allow_url_param and not is_authenticated:
                return jsonify({
                    'success': False,
                    'error': 'Sign-in required',
                    'code': 'SESSION_REQUIRED'
                }), 401
            
            if not resolve_self(kwargs, user_id):
                return _not_your_data()

            # 将user_id和认证状态注入到kwargs
            kwargs['current_user_id'] = user_id
            kwargs['is_authenticated'] = is_authenticated
            
            return f(*args, **kwargs)
        
        return decorated_function
    return decorator


def check_data_ownership(target_user_id=None):
    """
    装饰器：检查数据所有权
    用户只能访问自己的数据
    
    Args:
        target_user_id: 如果提供，检查该用户ID；否则从URL参数获取
    """
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            current_user_id, is_authenticated = get_current_user_from_request()
            
            if not current_user_id:
                return jsonify({
                    'success': False,
                    'error': 'Sign-in or guest identity required',
                    'code': 'AUTHENTICATION_REQUIRED'
                }), 401
            
            if not resolve_self(kwargs, current_user_id):
                return _not_your_data()

            # 确定要检查的目标用户ID
            check_user_id = target_user_id
            view_args = request.view_args or {}
            if not check_user_id and 'user_id' in kwargs:
                check_user_id = kwargs['user_id']
            elif not check_user_id and 'user_id' in view_args:
                check_user_id = view_args['user_id']
            
            # 如果没有指定目标用户，使用当前用户
            if not check_user_id:
                kwargs['user_id'] = current_user_id
            elif check_user_id != current_user_id:
                # 数据所有权检查失败
                return _not_your_data()
            
            kwargs['current_user_id'] = current_user_id
            kwargs['is_authenticated'] = is_authenticated
            
            return f(*args, **kwargs)
        
        return decorated_function
    return decorator


class UserDataIsolation:
    """
    用户数据隔离工具类
    提供常用的数据查询过滤方法
    """
    
    @staticmethod
    def filter_user_sessions(sessions, user_id):
        """过滤用户会话数据"""
        return [s for s in sessions if s.user_id == user_id]
    
    @staticmethod
    def filter_user_progress(progress_list, user_id):
        """过滤用户进度数据"""
        return [p for p in progress_list if p.user_id == user_id]
    
    @staticmethod
    def validate_user_access(target_user_id, current_user_id):
        """验证用户访问权限"""
        return target_user_id == current_user_id
    
    @staticmethod
    def get_user_context(user_id):
        """获取用户上下文信息"""
        auth_manager = get_auth_manager()
        if auth_manager:
            return auth_manager.get_user_info(user_id)
        return {'user_id': user_id}


# 快捷函数
def require_auth():
    """快捷装饰器：要求认证（允许URL参数）"""
    return require_authentication(allow_url_param=True)


def require_session_auth():
    """快捷装饰器：要求Session认证（不允许URL参数）"""
    return require_authentication(allow_url_param=False)


def check_ownership():
    """快捷装饰器：检查数据所有权"""
    return check_data_ownership()

