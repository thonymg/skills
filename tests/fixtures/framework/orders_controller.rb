class OrdersController < ApplicationController
  def index
    render json: current_user.orders
  end

  def current_user
    token = session[:token]
    User.find_by(token: token)
  end

  def to_param
    id.to_s
  end

  def order_params
    params.require(:order).permit(:status)
  end
end

class NotFound < StandardError
end
